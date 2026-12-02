# Private GitHub Apps for automation

Create separate GitHub Apps for release automation and pull request automation.
This keeps each credential limited to one job and makes the audit trail clear.

## Choose an owner and visibility

Create each App under the organization that owns the repositories, or under a
personal account for personal repositories. Set visibility to **Only on this
account** for a private App. Enterprise-owned Apps may use internal visibility
when they must be installed only inside that enterprise.

Private visibility controls who can install the App. A private key is a
credential used to authenticate the App. These are separate settings.

## Name and style the bots

Use `@<owner>/pr-bot` and `@<owner>/release-bot` as the App names.

Use the repository owner’s GitHub login to look up the current profile photo.
Use Vowen’s `setting-up-private-github-apps/scripts/prepare-badge.mts`
with `--owner OWNER --out bot-avatar.png`. It resolves the GitHub avatar and
renders the shared robot SVG at 112 px on a 200 px badge with a 6 px white
silhouette contour. The contour sits 8 px from the right and 4 px from the
top or bottom. The generator selects the quieter corner by measuring detail
and contrast under the silhouette, preferring the bottom on a tie. Use the
printed background color and check the circular preview at 32 px.

In each App’s **General → Display information**, upload the generated PNG,
choose **Set new avatar**, and enter the printed hex value in **Badge
background color**.

## Create the Release App

1. Open the owner's **Settings → Developer settings → GitHub Apps** page.
2. Select **New GitHub App**. Give it a clear name and description.
3. Leave webhook delivery disabled when the workflow does not receive events.
4. Set repository permissions to the minimum used by your release workflow:
   - **Contents: Read and write** to create commits, tags, and releases.
   - **Actions: Read and write** only when the App starts or manages workflow
     runs.
   - **Administration: Read-only** only when the workflow verifies repository
     rules or settings.
   - Keep **Workflows** and all other permissions at **No access** unless a
     reviewed workflow step needs them.
5. Save the App and install it on only the repositories that need releases.
   Record its **App ID** and installation details as non-secret configuration
   when your token flow needs them.
6. Generate a private key and store it in the same protected store. Do not put
   it in the repository, a prompt, a command argument, or an environment file.

## Create the PR App

Create a second App with the same owner and visibility steps. Grant only the
permissions required by its assigned work:

- **Contents: Read and write** to create a repair branch and its commit.
- **Pull requests: Read and write** to open and update pull requests.
- **Issues: Read and write** only when it must post issue comments or update
  issue metadata.
- **Metadata: Read-only** is supplied by GitHub.
- Keep **Actions**, **Workflows**, and **Administration** at **No access** unless
  a documented API call requires them.

Install it only on the repositories that need PR automation. Save its App ID,
installation ID, and private key through your credential manager. Do not reuse
the Release App key for the PR App.

## Keep credentials separate

GitHub shows a numeric **App ID** and a **Client ID**. They are different
identifiers. For App JWT authentication, GitHub accepts either as the issuer and
recommends the Client ID. The vowen's `setup:github:app` credential uses that
Client ID with the private key. An installation ID is needed only when the
token flow does not discover the installation from its owner and repository.
A client secret is for an OAuth user sign-in flow.

Store the two Apps as separate credential pairs. Restrict installation tokens
to the one repository and the permissions needed by the current job. Mint a
token only after validation is complete, pass it to the delivery step, and
expire it when the job ends. Never expose a private key or token to model
inference, tests, CodeQL extraction, or scripts from a proposed patch.

For GitHub Actions, store the Client ID in an Actions variable and the PEM key
in an Actions secret. Mint a short-lived installation token in the workflow and
request only the repository permissions that job uses. Pin any token-minting
action to a reviewed commit. A Client ID and private key can mint an App token;
the client secret is not needed unless the App uses OAuth user sign-in.

The vowen's `setup:github:app` command imports its configured PR or Release App
pair. It does not create or install Apps for another organization. Use your own
credential store and Actions settings for Apps that you own.

For code scanning alert retrieval, use a separate read-only credential with
Code scanning alerts permission, or a workflow token limited to
`security-events: read`. Do not expand either delivery App to read alerts just
for convenience.

## Test the setup

1. Check the App's permission summary and installation repository list.
2. Confirm that release and PR credentials are stored under separate names.
3. Mint a short-lived token for one repository and request only the permissions
   needed by the current step.
4. Verify that the token can perform the intended operation and is denied
   access to another repository and to Workflows.
5. Recheck the App permission page whenever the code starts using a new API.

GitHub's [installation guidance](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app),
[permission guide](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app),
and [private-key guidance](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps)
and [App JWT guidance](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)
describe the corresponding settings.
