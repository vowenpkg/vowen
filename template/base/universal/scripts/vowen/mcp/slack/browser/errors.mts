export class SlackSignInRequiredError extends Error {
  constructor() {
    super('Slack sign-in is open in the browser window.')
    this.name = 'SlackSignInRequiredError'
  }
}
