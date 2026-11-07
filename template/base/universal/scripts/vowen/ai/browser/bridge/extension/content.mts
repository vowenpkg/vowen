export function readGitHubAuthenticationState() {
  return {
    __proto__: null,
    authenticated: Boolean(
      document
        .querySelector('meta[name="user-login"]')
        ?.getAttribute('content'),
    ),
    documentId: `${location.origin}${location.pathname}`,
    url: location.href,
  }
}
