import { data } from './preset';
import { videoCodec } from './codecs';
import { parseArguments } from './arguments';
import type { CommandStage, Preset, SegmentArgument } from './types';
import type { Translate } from './i18n';

const forbidden = new Set('i ss sseof to t itsoffset itsscale copyts r fpsmax fps_mode vsync frames vframes aframes shortest pass passlogfile map filter filter_complex vf af lavfi vn an c codec vcodec acodec f enc_time_base video_track_timescale bsf timestamp y'.split(' '));
const filters = data.schema.fields!.滤镜排序系统.items!.fields!.滤镜标识符.values!;
const videoFilters = [filters.裁剪, filters.缩放, filters.锐化, filters.画面翻转, filters.色彩转换, filters.调色, filters.像素格式预先转换];
const audioFilters = [filters.音频响度标准化, filters.音频格式转换, filters.音频重采样];

// 视频段各自从零起算，只能使用逐帧处理的滤镜。音频始终在合并时处理。
export function segmentConflict(a: Preset, t: Translate): string {
  if (!a.视频参数_分段分钟) { return ''; }
  if (a.剪辑区间_方法 || a.剪辑区间_入点.trim() || a.剪辑区间_出点.trim()) { return t('分段编码不能同时设置剪辑区间，请清空剪辑方式和入出点。'); }
  if (!data.segments.minutes.includes(a.视频参数_分段分钟) || !data.segments.minimum.includes(a.视频参数_分段最低分钟)) { return t('无效的分段时长或最低输入时长'); }
  if (a.输出_输出文件参数使用方法 || a.视频参数_视频帧服务器_使用AviSynth || a.视频参数_视频帧服务器_使用VapourSynth || a.视频参数_比特率_控制方式 === 6) { return t('分段编码仅支持标准单次编码，请关闭帧服务器、两遍编码和特殊输出。'); }
  if ([a.自定义参数_完全自己写, a.自定义参数_开头参数, a.自定义参数_之前参数, a.自定义参数_之后参数, a.自定义参数_最后参数].some(v => v.trim())) { return t('分段编码仅支持在质量控制或音视频流参数中添加自定义选项'); }
  for (const text of [a.视频参数_质量控制_进阶参数集, a.自定义参数_视频参数, a.自定义参数_音频参数]) {
    for (const arg of parseArguments(text)) {
      if (arg.startsWith('-') && forbidden.has(arg.slice(1).split(/[:=]/, 1)[0].toLowerCase())) { return t('分段编码不能覆盖输入输出、时间轴或滤镜选项 {0}', arg); }
    }
  }
  const codec = videoCodec(a);
  if (!codec || codec.是否禁用 || codec.是否复制流 || a.视频参数_编码器_类型 === 2 || codec.类型 === '图片' || a.流控制_启用保留其他视频流 || a.流控制_将视频参数应用于指定流.length) { return t('分段编码需要重编码第一路视频，请选择视频编码器并取消指定或保留其他视频流。'); }
  if (a.视频参数_帧速率 || a.视频参数_帧速率模式) { return t('分段编码需要保留原始帧率，请清空帧速率和帧速率模式。'); }
  if (a.视频参数_烧录字幕_自己写滤镜取代所有设置.trim()) { return t('分段编码不支持自定义字幕滤镜'); }
  for (const item of a.滤镜排序系统) {
    const allowed = item.滤镜目标流类型 === 1 ? videoFilters : item.滤镜目标流类型 === 2 ? audioFilters : [];
    if (item.是自定义滤镜 || !allowed.includes(item.滤镜标识符)) {
      const name = Object.keys(filters).find(k => filters[k] === item.滤镜标识符);
      return t('分段编码不支持滤镜 {0}，请移除该滤镜或关闭分段编码。', name ?? item.滤镜标识符);
    }
  }
  return '';
}

export function segmentProbes(input: string, taskId: string, executable: string, minimum: number, t: Translate): CommandStage[] {
  const probe = (name: string, ...args: string[]): CommandStage => ({ name, taskId, executable, kind: 'probe', graph: '', maps: [], args: ['-v', 'error', ...args, input] });
  const stages = [probe(t('检查原片帧时间戳'), '-select_streams', 'v:0', '-show_entries', 'packet=pts_time:stream=r_frame_rate:format=start_time,duration', '-of', 'default=nw=1')];
  if (minimum) { stages.unshift(probe(t('检查分段最低输入时长'), '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1')); }
  return stages;
}

// 只绑定生成器写入的参数位置，用户路径和元数据即使含同名占位符也不会被替换。
export function segmentVideo(input: string, decode: string[], filter: string, encode: string[]) {
  const args = ['-hide_banner', '-n', '-xerror', '-ss'];
  const segmentArgs: Record<number, SegmentArgument> = {};
  const slot = (key: SegmentArgument, text: string) => { segmentArgs[args.length] = key; args.push(text); };
  slot('seek', '<起点秒>');
  args.push(...decode, '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn', '-map_chapters', '-1', '-vf', ['setpts=PTS-STARTPTS', filter].filter(Boolean).join(','), ...encode);
  args.push('-r'); slot('rate', '<帧率>');
  args.push('-frames:v'); slot('frames', '<帧数>');
  args.push('-video_track_timescale'); slot('timescale', '<时间基分母>');
  slot('part', '<分段>.mp4');
  return { args, segmentArgs };
}
