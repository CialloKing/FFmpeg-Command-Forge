import type { CommandStage, PlannedTask, Preset } from './types';
import { posixQuote, psQuote } from './preflight';

type Invoke = (stage: CommandStage) => string;
const verify = '-v error -select_streams v:0 -show_entries packet=pts:stream=time_base,extradata_hash -show_data_hash sha256 -of default=nw=1';

// 探测输出只有数值和哈希。源视频的 B 帧按显示顺序检查，每个成品段还须逐帧匹配时间基。
export const windowsSegmentHelpers = `
function Get-ForgeHash($file) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead((Get-Item -LiteralPath $file -Force).FullName)
  try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function New-ForgeLink($source, $target) {
  try { [void](New-Item -ItemType HardLink -Path $target -Target $source -ErrorAction Stop) }
  catch { [IO.File]::Copy($source, $target, $false) }
}
function Get-ForgeTimeline($probe, $arguments) {
  $pts = New-Object 'System.Collections.Generic.List[double]'
  $rate = $null; $duration = 0; $start = $null
  & $probe @arguments | ForEach-Object {
    if ($_ -match '^pts_time=(.*)$') { $pts.Add([double]$Matches[1]) }
    elseif ($_ -match '^r_frame_rate=(\\d+)/(\\d+)$') { $rate = @([int]$Matches[1], [int]$Matches[2]) }
    elseif ($_ -match '^duration=(.*)$') { $duration = [double]$Matches[1] }
    elseif ($_ -match '^start_time=(.*)$') { $start = [double]$Matches[1] }
  }
  if ($LASTEXITCODE -ne 0 -or !$pts.Count -or $rate[0] -le 0 -or $rate[1] -le 0 -or !($duration -gt 0) -or $start -ne 0) { throw 'Segmented encoding requires known duration, frame rate and zero start time.' }
  $pts.Sort()
  $step = $rate[1] / [double]$rate[0]
  $tolerance = [Math]::Min(0.001001, $step / 8)
  for ($i = 0; $i -lt $pts.Count; $i++) {
    if (!([Math]::Abs($pts[$i] - $i * $step) -le $tolerance)) { throw "Expected constant frame rate at frame $i." }
  }
  return @($pts.Count, $rate[0], $rate[1])
}
function Test-ForgePart($probe, $part, $count, $num, $den, $previous) {
  $seen = New-Object System.Collections.BitArray($count)
  $total = 0; $header = ''; $base = ''
  & $probe ${verify} $part | ForEach-Object {
    if ($_ -match '^pts=(.*)$') {
      $tick = [long]$Matches[1]
      $frame = $tick / $den
      if ($tick -lt 0 -or $tick % $den -or $frame -ge $count -or $seen[$frame]) { throw 'Invalid segment timestamp.' }
      $seen[$frame] = $true; $total++
    } elseif ($_ -match '^extradata_hash=(.+)$') { $header = $Matches[1] }
    elseif ($_ -match '^time_base=(.+)$') { $base = $Matches[1] }
  }
  if ($LASTEXITCODE -ne 0 -or $count -ne $total -or $base -ne "1/$num" -or !$header -or ($previous -and $previous -cne $header)) { throw 'Segment frame count, time base or codec header mismatch.' }
  return $header
}`;

// 片段校验通过后才放入断点目录。合并始终读本次工作目录，成功后仅移除用过的断点。
export function windowsSegments(task: PlannedTask, preset: Preset, invoke: Invoke): string {
  const [scan, video, merge] = task.stages.slice(-3);
  const probe = psQuote(scan.executable);
  const encode = `
  $forgeTotal, $forge_timescale, $forgeDen = Get-ForgeTimeline ${probe} @(${scan.args.map(psQuote).join(', ')})
  $forge_rate = "$forge_timescale/$forgeDen"
  $forgeDir = (New-Item -ItemType Directory -Path ([IO.Path]::Combine($forgeScratch, 'segments'))).FullName
  $forge_list = [IO.Path]::Combine($forgeDir, 'video.ffconcat')
  $forgeSourceHash = (Get-ForgeHash ${psQuote(task.input)}).Substring(0,24)
  $forgeToolHash = (Get-ForgeHash (Get-Command -CommandType Application ${psQuote(video.executable)} | Select-Object -First 1).Source).Substring(0,24)
  $forgeCache = [IO.Path]::Combine($forgeParent, ".forge-parts-${task.segmentKey}-$forgeSourceHash-$forgeToolHash")
  $forgeCacheInfo = [IO.Directory]::CreateDirectory($forgeCache)
  if ($forgeCacheInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid checkpoint directory.' }
  $forgeUsed = New-Object 'System.Collections.Generic.List[string]'
  $forgeSaved = @(Get-ChildItem -LiteralPath $forgeCache -File -Force | Where-Object { !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
  $forgeText = New-Object Text.StringBuilder
  [void]$forgeText.AppendLine('ffconcat version 1.0')
  $forgePerPart = ${preset.视频参数_分段分钟 * 60}.0 * $forge_timescale / $forgeDen
  $forgeCulture = [Globalization.CultureInfo]::InvariantCulture
  $forgeFirst = 0; $forgeHeader = ''
  for ($forgeIndex = 1; $forgeFirst -lt $forgeTotal; $forgeIndex++) {
    $forgeLast = [Math]::Min([double]$forgeTotal, [Math]::Round($forgeIndex * $forgePerPart))
    $forge_frames = [int]($forgeLast - $forgeFirst)
    if ($forge_frames -le 0) { throw 'Segment shorter than one frame.' }
    $forgeName = "$forgeIndex.mp4"
    $forge_part = [IO.Path]::Combine($forgeDir, $forgeName)
    $forge_seek = [Math]::Max(0.0, ($forgeFirst - 0.5) * $forgeDen / $forge_timescale).ToString('F6', $forgeCulture)
    $forgeHit = $null
    foreach ($saved in $forgeSaved) {
      if ($saved.Name -cmatch "^$forgeIndex-([a-f0-9]{64})[.]mp4$" -and (Get-ForgeHash $saved.FullName) -ceq $Matches[1]) {
        New-ForgeLink $saved.FullName $forge_part
        $forgeHit = $saved.FullName
        Write-Host "Reusing segment $forgeIndex"
        break
      }
    }
    if (!$forgeHit) { ${invoke(video)} }
    $forgeHeader = Test-ForgePart ${probe} $forge_part $forge_frames $forge_timescale $forgeDen $forgeHeader
    if (!$forgeHit) {
      $candidate = [IO.Path]::Combine($forgeCache, "$forgeIndex-$(Get-ForgeHash $forge_part).mp4")
      if (![IO.File]::Exists($candidate)) { New-ForgeLink $forge_part $candidate; $forgeHit = $candidate }
    }
    if ($forgeHit) { $forgeUsed.Add($forgeHit) }
    $forgeLength = [Math]::Round($forgeLast * $forgeDen / $forge_timescale, 6) - [Math]::Round($forgeFirst * $forgeDen / $forge_timescale, 6)
    [void]$forgeText.AppendLine("file $forgeName").AppendLine('duration ' + $forgeLength.ToString('F6', $forgeCulture))
    $forgeFirst = $forgeLast
  }
  [IO.File]::WriteAllText($forge_list, $forgeText.ToString(), [Text.UTF8Encoding]::new($false))
  ${invoke(merge)}
  foreach ($saved in $forgeUsed) { Remove-Item -LiteralPath $saved -Force -ErrorAction SilentlyContinue }
  try { [IO.Directory]::Delete($forgeCache, $false) } catch [IO.IOException] {}`;
  if (!task.shortInput) { return encode; }
  return `$forgeDuration = & ${probe} ${task.stages[0].args.map(psQuote).join(' ')}
if ($LASTEXITCODE -ne 0) { throw 'Duration probe failed.' }
if ([double]$forgeDuration -gt 0 -and [double]$forgeDuration -lt ${preset.视频参数_分段最低分钟 * 60}) {
  ${invoke(task.shortInput)}
} else {${encode}
}`;
}

// 使用 POSIX awk，避免依赖 Bash 4 的关联数组。分数帧率按绝对帧号计算，避免累积舍入误差。
export const posixSegmentHelpers = String.raw`forge_timeline() {
  LC_ALL=C awk -F= -v seconds="$1" '
    function rounded(x,    i) { i = int(x); return i + (x-i > 0.5 || (x-i == 0.5 && i%2)) }
    function invalid() { print "Expected constant frame rate, known duration and zero start time." > "/dev/stderr"; exit 1 }
    $1 == "r_frame_rate" && $2 ~ /^[0-9]+\/[0-9]+$/ { split($2, rate, "/"); num = rate[1]+0; den = rate[2]+0 }
    $1 == "start_time" && $2 ~ /^-?0+(\.0+)?$/ { zero = 1 }
    $1 == "duration" && $2 ~ /^[0-9]+(\.[0-9]+)?$/ { duration = $2+0 }
    $1 == "pts_time" { pts[n++] = $2 }
    END {
      if (!zero || duration <= 0 || num <= 0 || den <= 0 || !n) invalid()
      tolerance = den / num / 8
      if (tolerance > 0.001001) tolerance = 0.001001
      for (i=0; i<n; i++) {
        if (pts[i] !~ /^-?[0-9]+(\.[0-9]+)?$/) invalid()
        frame = int(pts[i]*num/den + 0.5)
        delta = pts[i] - frame*den/num
        if (frame >= n || seen[frame]++ || delta < -tolerance || delta > tolerance) invalid()
      }
      per = seconds*num/den
      for (first=0; first<n; first=last) {
        last = rounded(++part * per)
        if (last > n) last = n
        if (last <= first) invalid()
        seek = first ? (first-0.5)*den/num : 0
        len = rounded(last*den/num*1e6) - rounded(first*den/num*1e6)
        printf "%d %.6f %d %d %d %.6f\n", part, seek, last-first, num, den, len/1e6
      }
    }' "$2"
}
forge_verify_part() {
  LC_ALL=C awk -F= -v count="$1" -v num="$2" -v den="$3" -v previous="$4" '
    $1 == "pts" { i=$2/den; if ($2 !~ /^[0-9]+$/ || $2%den || i>=count || seen[i]++) bad=1; n++ }
    $1 == "time_base" { base=$2 }
    $1 == "extradata_hash" { header=$2 }
    END {
      if (bad || n!=count || base!="1/" num || !header || (previous && previous!=header)) {
        print "Segment frame count, time base or codec header mismatch." > "/dev/stderr"; exit 1
      }
      print header
    }' "$5"
}`;

export function posixSegments(task: PlannedTask, preset: Preset, invoke: Invoke, macos: boolean): string {
  const hash = macos ? 'shasum -a 256' : 'sha256sum';
  const [scan, video, merge] = task.stages.slice(-3);
  const probe = posixQuote(scan.executable);
  const encode = `
  forge_dir="$forge_scratch/segments"
  mkdir -- "$forge_dir" || exit 1
  forge_list="$forge_dir/video.ffconcat"
  ${probe} ${scan.args.map(posixQuote).join(' ')} > "$forge_dir/probe" || exit 1
  forge_timeline ${preset.视频参数_分段分钟 * 60} "$forge_dir/probe" > "$forge_dir/parts" || exit 1
  forge_hash() {
    local result
    result=$(${hash} < "$1") || return 1
    printf '%s' "$result" | cut -c 1-64
  }
  forge_exe=$(command -v ${posixQuote(video.executable)}) || exit 1
  forge_source_hash=$(forge_hash ${posixQuote(task.input)}) || exit 1
  forge_tool_hash=$(forge_hash "$forge_exe") || exit 1
  forge_cache="$(dirname -- "$forge_output")/.forge-parts-${task.segmentKey}-$(printf '%s' "$forge_source_hash" | cut -c 1-24)-$(printf '%s' "$forge_tool_hash" | cut -c 1-24)"
  [ ! -L "$forge_cache" ] && mkdir -p -- "$forge_cache" || exit 1
  forge_used=()
  if [ -n "\${ZSH_VERSION:-}" ]; then unsetopt nomatch; fi
  printf '%s\\n' 'ffconcat version 1.0' > "$forge_list" || exit 1
  forge_header=
  while read -r forge_index forge_seek forge_frames forge_timescale forge_den forge_length <&3; do
    forge_part="$forge_dir/$forge_index.mp4"
    forge_rate="$forge_timescale/$forge_den"
    forge_hit=
    for saved in "$forge_cache/$forge_index-"*.mp4; do
      [ -f "$saved" ] && [ ! -L "$saved" ] || continue
      saved_hash=$(forge_hash "$saved") || exit 1
      [ "$saved" = "$forge_cache/$forge_index-$saved_hash.mp4" ] || continue
      link -- "$saved" "$forge_part" || exit 1
      forge_hit=$saved
      printf 'Reusing segment %s\\n' "$forge_index"
      break
    done
    if [ -z "$forge_hit" ]; then
      ${invoke(video)}
    fi
    ${probe} ${verify} "$forge_part" > "$forge_dir/check" || exit 1
    forge_header=$(forge_verify_part "$forge_frames" "$forge_timescale" "$forge_den" "$forge_header" "$forge_dir/check") || exit 1
    if [ -z "$forge_hit" ]; then
      saved_hash=$(forge_hash "$forge_part") || exit 1
      candidate="$forge_cache/$forge_index-$saved_hash.mp4"
      if [ ! -e "$candidate" ] && [ ! -L "$candidate" ]; then
        link -- "$forge_part" "$candidate" || exit 1
        forge_hit=$candidate
      fi
    fi
    if [ -n "$forge_hit" ]; then forge_used+=("$forge_hit"); fi
    printf 'file %s.mp4\\nduration %s\\n' "$forge_index" "$forge_length" >> "$forge_list" || exit 1
  done 3< "$forge_dir/parts" || exit 1
  ${invoke(merge)}
  for saved in "\${forge_used[@]}"; do rm -f -- "$saved"; done
  rmdir -- "$forge_cache" 2>/dev/null || true`;
  if (!task.shortInput) { return encode; }
  return `forge_duration=$(${probe} ${task.stages[0].args.map(posixQuote).join(' ')}) || exit 1
if LC_ALL=C awk -v d="$forge_duration" 'BEGIN { exit !(d+0>0 && d+0<${preset.视频参数_分段最低分钟 * 60}) }'; then
  ${invoke(task.shortInput)}
else${encode}
fi`;
}
