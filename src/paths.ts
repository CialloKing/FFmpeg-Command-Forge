export type PathStyle = 'windows' | 'posix';
export const pathStyle = (platform: string): PathStyle => platform === 'windows' ? 'windows' : 'posix';
const separatorIndex = (p: string, style: PathStyle) => style === 'windows' ? Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) : p.lastIndexOf('/');
export const filename = (p: string, style: PathStyle = 'windows') => p.slice(separatorIndex(p, style) + 1);
export const dirname = (p: string, style: PathStyle = 'windows') => p.slice(0, separatorIndex(p, style) + 1);
export const extension = (p: string, style: PathStyle = 'windows') => { const n = filename(p, style); return n.includes('.') ? n.slice(n.lastIndexOf('.')) : ''; };
export const stem = (p: string, style: PathStyle = 'windows') => { const n = filename(p, style); return n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n; };
export const withoutExtension = (p: string, style: PathStyle = 'windows') => dirname(p, style) + stem(p, style);
export function join(dir: string, name: string, style = dir): string {
  const windows = style === 'windows' || style !== 'posix' && style.includes('\\');
  return dir ? dir.replace(windows ? /[\\/]+$/ : /\/+$/, '') + (windows ? '\\' : '/') + name : name;
}
export function splitTrailingSerial(value: string): { base: string; digits: string } {
  const digits = value.match(/\d+$/)?.[0] ?? '';
  return { base: value.slice(0, value.length - digits.length), digits };
}

export const windowsAbsolute = (path: string) => /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path);
export const isProtocol = (path: string) => !/^[a-z]:/i.test(path) && /^[a-z][a-z0-9+.-]*:/i.test(path);
export const isPresetPathField = (field: string) => /文件路径|文件夹|脚本文件|输出位置|^输出目录$/.test(field);
export const isAbsolute = (path: string, windows: boolean) => windows ? windowsAbsolute(path) : path.startsWith('/');

function pathParts(value: string, windows: boolean) {
  const path = windows ? value.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\/(?=[a-z]:\/)/i, '') : value;
  const volume = path.match(windows ? /^(?:\/\/[^/]+\/[^/]+(?:\/|$)|[a-z]:\/|\/)/i : /^\//)?.[0] ?? '';
  const parts: string[] = [];
  for (const part of path.slice(volume.length).split('/')) {
    if (!part || part === '.') { continue; }
    if (part !== '..') { parts.push(windows ? part.replace(/[ .]+$/, '') : part); }
    else if (parts.length && parts.at(-1) !== '..') { parts.pop(); }
    else if (!volume) { parts.push(part); }
  }
  return { volume: volume ? volume.replace(/\/?$/, '/') : '', parts };
}

export function pathKey(value: string, windows: boolean): string {
  const { volume, parts } = pathParts(value, windows);
  const key = volume + parts.join('/');
  return windows ? key.toLowerCase() : key;
}

export function relativeSubdirectory(directory: string, root: string, cwd: string, windows: boolean): string {
  const normalize = (value: string) => pathParts(cwd && !isAbsolute(value, windows) ? join(cwd, value, windows ? '\\' : '/') : value, windows);
  // Compare normalized path components before using any suffix as an output subdirectory.
  const source = normalize(directory), base = normalize(root);
  const key = (value: string) => windows ? value.toLowerCase() : value;
  if (key(source.volume) !== key(base.volume) || source.parts.length < base.parts.length) { return ''; }
  if (base.parts.some((part, index) => key(part) !== key(source.parts[index]))) { return ''; }
  const relative = source.parts.slice(base.parts.length);
  return relative.includes('..') ? '' : relative.join(windows ? '\\' : '/');
}

export const isPlaceholder = (p: string) => /^<.*>$/.test(p);
export const filterPath = (p: string, style: PathStyle = 'windows') => isPlaceholder(p) ? p : style === 'posix' ? p.replaceAll('\\', '\\\\') : p.startsWith('\\\\') ? '\\\\' + p.slice(2).replaceAll('\\', '\\\\') : /^[A-Za-z]:/.test(p) ? p[0] + '\\:' + p.slice(2).replaceAll('\\', '\\\\') : p.replaceAll('\\', '\\\\');
export function filterOptionValue(value: string): string {
  // The option parser reads colon and backslash after the filtergraph parser removes its quotes.
  const option = value.replace(/[\\':]|^\s+|\s+$/g, match => match.replace(/./gs, '\\$&'));
  return "'" + option.replaceAll("'", "'\\''") + "'";
}
export function substitute(text: string, input: string, output: string, style: PathStyle = 'windows'): string {
  const preview = ['<输入文件>', '<InputFile>'].includes(input.trim());
  const directory = dirname(input, style);
  // The original directory placeholder omits the last separator except at a root.
  const folder = directory.length > 1 ? directory.slice(0, -1) : directory;
  const name = filename(input, style);
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  let inputWithoutExtension = base;
  if (folder && base) {
    const separator = style === 'posix' ? 'posix' : input.includes('\\') || !input.includes('/') ? '\\' : '/';
    inputWithoutExtension = (style === 'posix' ? /\/$/ : /[\\/]$/).test(folder) ? folder + base : join(folder, base, separator);
  }
  const replacement: Record<string, string> = {
    '<\\InputFileWithOutExtension>': preview ? '<\\InputFileWithOutExtension>' : filterPath(inputWithoutExtension, style),
    '<\\InputFilePath>': preview ? '<\\InputFilePath>' : filterPath(folder, style),
    '<InputFileWithOutExtension>': preview ? '<InputFileWithOutExtension>' : inputWithoutExtension,
    '<InputFileNameWithOutExtension>': preview ? '<InputFileNameWithOutExtension>' : base,
    '<InputFilePath>': preview ? '<InputFilePath>' : folder,
    '<InputFileName>': preview ? '<InputFileName>' : name,
    '<InputFile>': input,
    '<OutputFile>': output, '<输入文件>': input, '<输出文件>': output
  };
  // A replacement callback keeps literal $ sequences in paths, as .NET String.Replace does.
  for (const [key, value] of Object.entries(replacement)) { text = text.replaceAll(key, () => value); }
  return text;
}
// 两段时钟为分:秒，只有带小时的写法才限制分钟小于 60。
export function seconds(value: string): number | undefined {
  const v = String(value).trim();
  let n: number;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v)) {
    n = Number(v);
  } else {
    const clock = /^(?:(\d+):)?(\d{1,2}):([0-5]\d(?:\.\d+)?)$/.exec(v);
    if (!clock || clock[1] !== undefined && Number(clock[2]) >= 60) { return undefined; }
    n = Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  }
  return n >= 0 && n < 922337203685.4776 ? n : undefined; // TimeSpan.MaxValue.TotalSeconds
}
export const formatSeconds = (n: number) => Number((Math.sign(n) * Math.round(Math.abs(n) * 1e6) / 1e6).toFixed(6)).toString();
