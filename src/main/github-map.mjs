// Pure mapping from GitHub's REST shapes to what the renderer shows, shared by
// the Electron main process (github-api.js) and the Kitsunebi build.

export const mapRepo = r => ({
  fullName: r.full_name,
  description: r.description || '',
  private: !!r.private,
  stars: r.stargazers_count || 0,
  language: r.language || '',
  updatedAt: r.pushed_at || r.updated_at || '',
  htmlUrl: r.html_url
})

// Plain text searches YOUR repos (it's a repo browser, not GitHub-wide
// search). Queries with qualifiers or owner/name slashes go out as-is.
export function repoListPath(query, page, login) {
  const q = String(query ?? '').trim()
  const scoped = q && !/[:/]/.test(q) && login ? `${q} user:${login} fork:true` : q
  return q
    ? `/search/repositories?q=${encodeURIComponent(scoped)}&per_page=30&page=${page}`
    : `/user/repos?sort=pushed&per_page=30&page=${page}`
}

export function mapSearchItem(it) {
  return {
    repo: (it.repository_url || '').split('/repos/')[1] || '',
    number: it.number,
    title: it.title,
    htmlUrl: it.html_url,
    updatedAt: it.updated_at,
    draft: !!it.draft
  }
}

export const WORK_QUERIES = {
  prs: 'is:open is:pr author:@me archived:false',
  reviewRequests: 'is:open is:pr review-requested:@me archived:false',
  issues: 'is:open is:issue assignee:@me archived:false'
}

// The notification subject URL is an API URL; turn it into the web page.
function threadWebUrl(n) {
  const api = n.subject?.url || ''
  if (!api) return n.repository?.html_url || ''
  return api
    .replace('https://api.github.com/repos/', 'https://github.com/')
    .replace('/pulls/', '/pull/')
}

export const mapNotification = n => ({
  id: n.id,
  reason: n.reason,
  unread: !!n.unread,
  title: n.subject?.title || '',
  type: n.subject?.type || '',
  repo: n.repository?.full_name || '',
  updatedAt: n.updated_at,
  htmlUrl: threadWebUrl(n)
})
