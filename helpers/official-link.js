// The main button of a game page leads straight to its official link: what the
// visitor does there (visit a site, download a file, view a page) and the name
// of the place, for the button's label.

// Platforms go by their name rather than their address. `download` matches their
// pages made to download something: a release, a mod, a shared file.
const PLATFORMS = [
  { host: 'github.com', name: 'GitHub' },
  { host: 'gitlab.com', name: 'GitLab' },
  { host: 'codeberg.org', name: 'Codeberg' },
  { host: 'nexusmods.com', name: 'Nexus Mods', download: /\/mods\/\d+/ },
  { host: 'gamebanana.com', name: 'GameBanana', download: /^\/(mods|tools|wips)\/\d+/ },
  { host: 'romhacking.net', name: 'Romhacking.net', download: /^\/(utilities|hacks|translations)\/\d+/ },
  { host: 'moddb.com', name: 'ModDB' },
  { host: 'gamefront.com', name: 'GameFront', download: /\/file\// },
  { host: 'modworkshop.net', name: 'ModWorkshop', download: /^\/mod\/\d+/ },
  { host: 'sourceforge.net', name: 'SourceForge', download: /\/files(\/|$)/ },
  { host: 'mediafire.com', name: 'MediaFire', download: /^\/(file|folder)\// },
  { host: 'mega.nz', name: 'MEGA', download: /^\/(file|folder)\// },
  { host: 'drive.google.com', name: 'Google Drive', download: /^\/(file|drive|uc|open)/ },
  { host: 'dropbox.com', name: 'Dropbox', download: /^\/(s|sh|scl)\// },
  { host: 'yadi.sk', name: 'Yandex Disk', download: /^\/[di]\// },
  { host: 'archipelago.gg', name: 'Archipelago' },
  { host: 'multiworld.gg', name: 'MultiworldGG' },
  { host: 'itch.io', name: 'itch.io', subdomains: true },
  { host: 'gamejolt.com', name: 'Game Jolt' },
  { host: 'steamcommunity.com', name: 'Steam' },
  { host: 'store.steampowered.com', name: 'Steam' },
  { host: 'youtube.com', name: 'YouTube' },
  { host: 'twitch.tv', name: 'Twitch' },
  { host: 'reddit.com', name: 'Reddit' },
  { host: 'patreon.com', name: 'Patreon' },
  { host: 'ko-fi.com', name: 'Ko-fi' },
  { host: 'speedrun.com', name: 'speedrun.com' },
  { host: 'sites.google.com', name: 'Google Sites' },
  { host: 'web.archive.org', name: 'Wayback Machine' },
  { host: 'archive.org', name: 'Internet Archive' }
];

// A file behind the address, the releases of a repository (GitHub, GitLab or a
// forge of its own), or a download page of a site or forum
const FILE = /\.(zip|7z|rar|gz|xz|exe|msi|jar|dmg|apk|appimage|apworld|pyz|ips|bps)$/i;
const RELEASES = /^\/[^/]+\/[^/]+(\/-)?\/releases(\/|$)/;
const DOWNLOAD_PAGE = /\/(downloads?|files\/file)\/[^/]+/i;
// The front page of a site: no path, or only a home page or a language
const FRONT_PAGE = /^\/((index\.\w+|home|en|fr|es|de|it|pt|ja)\/?)?$/i;
// Each project of a github.io address is a site of its own
const PROJECT_SITE = /^\/[^/]+\/?$/;

/**
 * { url, action: 'visit' | 'download' | 'view', place }, null without a usable link
 */
function officialLink(url) {
  let parsed;
  try {
    parsed = new URL(String(url || '').trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(parsed.protocol)) return null;

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  const { pathname, search } = parsed;
  const platform = PLATFORMS.find((p) => host === p.host || (p.subdomains && host.endsWith(`.${p.host}`)));

  let action = 'view';
  if (platform?.download?.test(pathname) || [FILE, RELEASES, DOWNLOAD_PAGE].some((page) => page.test(pathname))) {
    action = 'download';
  } else if (!platform && !search && (FRONT_PAGE.test(pathname) || (host.endsWith('.github.io') && PROJECT_SITE.test(pathname)))) {
    action = 'visit';
  }
  return { url: parsed.href, action, place: platform?.name || host };
}

module.exports = { officialLink };
