/** The command that opens a file or an address on this platform, or null where there is none. */
export function openCommandFor(platform) {
  if (platform === 'darwin') return { cmd: 'open', args: [] };
  if (platform === 'linux') return { cmd: 'xdg-open', args: [] };
  if (platform === 'win32') return { cmd: 'cmd', args: ['/c', 'start', ''] };
  return null;
}
