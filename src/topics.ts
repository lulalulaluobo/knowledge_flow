/** 只从已选的主题子目录向上定位，不跨不同资料库扩展。 */
export function topicRoot(folders: readonly string[]): string | undefined {
  const roots = new Set(folders.flatMap(path => {
    const match = /^((?:.*\/)?主题复习)\/[^/]+(?:\/(?:体系主卡|工具卡))?$/.exec(path);
    return match ? [match[1]!] : [];
  }));
  const [root] = roots;
  if (!root || roots.size !== 1 || folders.some(p => p === "" || p === root || root.startsWith(p + "/"))) return;
  return root;
}

export function groupOf(path: string) {
  const match = /(?:^|\/)主题复习\/([^/]+)\/(体系主卡|工具卡)\/[^/]+\.md$/.exec(path);
  if (match) return { topic: match[1]!, kind: match[2]! };
  if (/(?:^|\/)英语知识卡片\//.test(path)) return { topic: "英语", kind: "" };
}

export function topicLibrary<T extends {path: string}>(files: ReadonlySet<T>, topic: string, kind: string) {
  if (!topic) return files;
  return new Set([...files].filter(file => {
    const group = groupOf(file.path);
    if (!group) return false;
    if (topic === "英语") return group.topic === topic;
    return !!group.kind && (topic === "*" || group.topic === topic) && (!kind || group.kind === kind);
  }));
}

export function studyTitle(name: string): string {
  return name.replace(/^\S+?(?:体系\d+|工具)\s+/, "").replace(/^(OEE|8D)(?=[^ ])/,"$1 ");
}
