# GitHub image and video attachments

Use GitHub CLI's `--attach` for PR charts, screenshots, and videos. Do not assume
uploads require a browser. See the official guides for
[attaching a file](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli#attaching-a-file)
and [embedding it in Markdown](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli#embedding-an-attachment-in-markdown).

Keep review-only images outside version control. Do not create an asset branch,
commit an image, or create a release merely to host a PR attachment. Maintained
product assets follow their repository's normal asset policy.

## Update a PR chart in place

Write the complete intended body to a temporary Markdown file. Reference the
same local path passed to `--attach`:

```md
The measured download reduction is 0.78%.

![Published and proposed package sizes](/tmp/package-sizes.svg)
```

```sh
gh pr edit 123 --repo owner/repo \
  --body-file /tmp/pr-body.md \
  --attach /tmp/package-sizes.svg
```

GitHub CLI uploads the image and replaces its local Markdown path with the asset
URL, preserving the inline position and alt text. Unreferenced attachments are
appended. Repeat `--attach` for multiple files. For an appended image, supply alt
text as `--attach '/tmp/package-sizes.svg#Published and proposed package sizes'`.

The flag works on `gh issue` and `gh pr` create, edit, and comment commands.
Use edit for an existing body; post a comment only when authorized. Video image
references must occupy their own paragraph to render as players. Video alt text
is not supported. Uploads support images and media, not arbitrary report files.

## Permissions and verification

Uploads require **push access to the target repository**. Owning the PR or having
push access to its source fork does not establish access to the upstream target.
Check installed command help for `--attach`; do not infer support from memory.

If upload permission is missing, report that specific limitation. Do not silently
create an issue, comment, branch, or release elsewhere to host the file. An
existing authorized attachment URL can be referenced without uploading again.

After editing, read back the body and verify the hosted image. Check for leftover
local paths, stale charts, duplicate attachments, and partial upload failures
before retrying. An error alone does not prove the body was left unchanged.
