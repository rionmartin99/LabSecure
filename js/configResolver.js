function normalizeRemoteUrl(url) {
  const clean = String(url || '').trim().replace(/\/+$/g, '');
  if (!/^https?:\/\/[^/\s]+/i.test(clean)) return '';
  return clean;
}

function detectGithubRepoFromLocation() {
  const host = String(window.location.hostname || '').toLowerCase();
  if (!host.endsWith('.github.io')) return null;

  const owner = host.slice(0, -'.github.io'.length);
  if (!owner) return null;

  const segments = window.location.pathname.split('/').filter(Boolean);
  const repo = segments.length > 0 ? segments[0] : `${owner}.github.io`;
  return { owner, repo };
}

export async function resolveRemoteConfig() {
  // 1. On GitHub Pages, read remote-config.json via GitHub Contents API for instant (<1s) updates
  const gh = detectGithubRepoFromLocation();
  if (gh) {
    try {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(
        gh.repo
      )}/contents/remote-config.json?t=${Date.now()}`;
      const res = await fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github.raw+json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        const remoteUrl = normalizeRemoteUrl(data?.remoteUrl);
        if (remoteUrl) {
          return {
            remoteUrl,
            updatedAt: data.updatedAt || null,
            source: 'github-api',
          };
        }
      }
    } catch {
      // Fall back to static remote-config.json below
    }
  }

  // 2. Static fallback (works on custom domains, local preview, or if GitHub API rate-limited)
  try {
    const res = await fetch(`./remote-config.json?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const remoteUrl = normalizeRemoteUrl(data?.remoteUrl);
      if (remoteUrl) {
        return {
          remoteUrl,
          updatedAt: data.updatedAt || null,
          source: 'static-config',
        };
      }
    }
  } catch {
    // Ignore
  }

  return {
    remoteUrl: '',
    updatedAt: null,
    source: 'none',
  };
}
