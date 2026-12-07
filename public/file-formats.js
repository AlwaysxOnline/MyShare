const fileFormats = [
  { suffix: /^(?:doc|docx|docm|dot|dotx|dotm)$/, group: '文档', icon: 'word', label: 'Word 文档' },
  { suffix: /^(?:md|markdown|mdx)$/, group: '文档', icon: 'markdown', label: 'Markdown 文档' },
  { suffix: /^pdf$/, group: '文档', icon: 'pdf', label: 'PDF 文档' },
  { suffix: /^(?:xlsx?|xlsm|ods|numbers|csv|tsv)$/, group: '文档', icon: 'sheet', label: '表格' },
  { suffix: /^(?:pptx?|pptm|odp|key)$/, group: '文档', icon: 'slides', label: '演示文稿' },
  { suffix: /^(?:txt|log|rtf|odt|pages|epub)$/, group: '文档', icon: 'document', label: '文档' },
  { suffix: /^(?:mp4|m4v|mov|mkv|webm|avi|wmv|flv|mpeg|mpg|3gp|mts|m2ts)$/, group: '视频', icon: 'video', label: '视频' },
  { suffix: /^(?:mp3|m4a|aac|wav|flac|ogg|opus|aiff|wma|m4b|alac)$/, group: '音频', icon: 'audio', label: '音频' },
  { suffix: /^(?:zip|rar|7z|tar|gz|bz2|xz|zst|tgz|tbz2|txz)$/, group: '压缩包', icon: 'archive', label: '压缩包' },
  { suffix: /^apk$/, group: '安装包', icon: 'apk', label: 'APK 安装包' },
  { suffix: /^(?:aab|ipa|dmg|pkg|msi|exe|msix|appx|deb|rpm)$/, group: '安装包', icon: 'package', label: '安装包' },
  { suffix: /^(?:json|xml|ya?ml|toml|sql|js|mjs|ts|jsx|tsx|html?|css|py|sh|java|kt|go|rs|c|cpp|h)$/, group: '代码与数据', icon: 'code', label: '代码或数据文件' },
];

export function fileExtension(name) {
  return /^.+\.([^.]+)$/u.exec(name)?.[1].toLowerCase();
}

export function fileFormat(item) {
  if (item.imageUrl) return { group: '图片', icon: 'image', label: '图片' };
  const suffix = fileExtension(item.name);
  const format = suffix && fileFormats.find((candidate) => candidate.suffix.test(suffix));
  return format || { group: suffix ? `.${suffix}` : '其他文件', icon: 'file', label: '文件' };
}

export function byteLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${+(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${+(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${+(bytes / 1024 ** 3).toFixed(1)} GB`;
}
