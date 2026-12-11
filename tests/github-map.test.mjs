import { describe, expect, it } from 'vitest'
import { mapNotification, mapRepo, mapSearchItem, repoListPath } from '../src/main/github-map.mjs'

describe('github-map', () => {
  it('lists your repos, or searches them', () => {
    expect(repoListPath('', 2, 'fox')).toBe('/user/repos?sort=pushed&per_page=30&page=2')
    expect(repoListPath('sush', 1, 'fox')).toBe(`/search/repositories?q=${encodeURIComponent('sush user:fox fork:true')}&per_page=30&page=1`)
    // Qualifiers and owner/name go out as typed.
    expect(repoListPath('org/app', 1, 'fox')).toContain(encodeURIComponent('org/app') + '&')
    expect(repoListPath('language:rust', 1, 'fox')).toContain(encodeURIComponent('language:rust') + '&')
  })

  it('maps repos, search items and notifications', () => {
    expect(mapRepo({ full_name: 'a/b', private: 1, stargazers_count: 3, pushed_at: 't', html_url: 'u' }))
      .toEqual({ fullName: 'a/b', description: '', private: true, stars: 3, language: '', updatedAt: 't', htmlUrl: 'u' })
    expect(mapSearchItem({ repository_url: 'https://api.github.com/repos/a/b', number: 7, title: 'T', html_url: 'h', updated_at: 'u' }))
      .toEqual({ repo: 'a/b', number: 7, title: 'T', htmlUrl: 'h', updatedAt: 'u', draft: false })
    const n = mapNotification({ id: '9', reason: 'mention', unread: true, subject: { title: 'Fix', type: 'PullRequest', url: 'https://api.github.com/repos/a/b/pulls/4' }, repository: { full_name: 'a/b' }, updated_at: 'u' })
    expect(n.htmlUrl).toBe('https://github.com/a/b/pull/4')
    expect(n).toMatchObject({ id: '9', unread: true, repo: 'a/b', type: 'PullRequest' })
  })
})
