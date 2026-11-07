import { extensionChrome } from '../chrome.mts'

export function announceNpmContextVisit(): void {
  if (window.top === window && location.origin === 'https://www.npmjs.com') {
    void extensionChrome.runtime
      .sendMessage({ type: 'npm-context-visit' })
      .catch(() => undefined)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', announceNpmContextVisit)
  announceNpmContextVisit()
}
