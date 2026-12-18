// The folder a canvas belongs to: its last name, and its whole path with the home folder shown as ~.
export type Folder = { name: string; path: string }

const SEP = /[\\/]/

export function folderOf(dir: string, home?: string): Folder {
  const trimmed = dir.length > 1 ? dir.replace(/[\\/]+$/, "") : dir
  const name = trimmed.split(SEP).pop() || trimmed
  // Only a whole folder name matches, so /home/samuel isn't shortened against /home/sam.
  const inHome = home && (trimmed === home || (trimmed.startsWith(home) && SEP.test(trimmed[home.length] ?? "")))
  const path = inHome ? `~${trimmed.slice(home.length)}` : trimmed

  return { name, path }
}

// The browser tab's title, so tabs of several fl0s can be told apart.
export function tabTitle(folder?: Folder): string {
  return folder ? `${folder.name} · fl0` : "fl0"
}
