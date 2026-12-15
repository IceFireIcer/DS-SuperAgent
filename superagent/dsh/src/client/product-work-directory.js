export function workDirectoryRoot(directory) {
  return directory?.unavailable ? undefined : directory?.root
}

// Both DSH picker Factories can be mounted. Only this product Host's advertised backend can serve the menu.
export function directoryMenuOptions({ default: saved, picker, directories }) {
  return {
    team: workDirectoryRoot(saved),
    picker: picker === 'native' || picker === 'browse' ? picker : null,
    folders: directories.map(({ root, title }) => ({ path: root, title })),
  }
}
