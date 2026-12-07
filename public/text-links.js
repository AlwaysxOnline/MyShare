function trimUrl(raw) {
  let end = raw.length;
  const balance = { ')': 0, ']': 0, '}': 0 };
  for (const character of raw) {
    if (Object.hasOwn(balance, character)) balance[character]--;
    else if (character === '(') balance[')']++;
    else if (character === '[') balance[']']++;
    else if (character === '{') balance['}']++;
  }
  while (end > 0) {
    const character = raw[end - 1];
    if (/[.,;:!?]/u.test(character)) end--;
    else if (Object.hasOwn(balance, character) && balance[character] < 0) {
      balance[character]++;
      end--;
    } else break;
  }
  return raw.slice(0, end);
}

export function findTextLinks(content) {
  const links = [];
  for (const match of content.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"'“”‘’（），。、「」『』【】《》！？；：]+/giu)) {
    if (match.index > 0 && /[@./]/u.test(content[match.index - 1])) continue;
    const label = trimUrl(match[0]);
    try {
      const url = new URL(/^www\./i.test(label) ? `https://${label}` : label);
      if (url.username || url.password) continue;
      links.push({ start: match.index, end: match.index + label.length, label, url: url.href });
    } catch {
      // Incomplete URLs stay in the original text.
    }
  }
  return links;
}
