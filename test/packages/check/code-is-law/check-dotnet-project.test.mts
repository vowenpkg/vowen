import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDotnetFileText,
  checkDotnetProject,
  runCheckDotnetProjectCli,
} from '../../../../packages/check/code-is-law/check-dotnet-project.mts'

test('checkDotnetFileText catches insecure NuGet settings and unsafe .csproj/props directives', () => {
  const cleanNuget = [
    '<!-- nuget config -->',
    '<configuration><packageSources>',
    '  <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />',
    '</packageSources></configuration>',
  ].join('\n')
  assert.deepEqual(checkDotnetFileText('nuget.config', cleanNuget), [])

  const badNuget = [
    '<add key="bad" value="http://feeds.example.com/v3/index.json" allowInsecureConnections="true" />',
    '<add key="ClearTextPassword" value="secret" />',
  ].join('\n')
  assert.deepEqual(
    checkDotnetFileText('NuGet.Config', badNuget).map(v => v.rule),
    [
      'nuget-plaintext-source',
      'nuget-insecure-connections',
      'nuget-cleartext-password',
    ],
  )

  const badProj = [
    '<Project>',
    '  <PropertyGroup>',
    '    <AllowUnsafeBlocks>true</AllowUnsafeBlocks>',
    '    <NoWarn>CS1591;CA5350</NoWarn>',
    '  </PropertyGroup>',
    '  <ItemGroup>',
    '    <PackageReference Include="Newtonsoft.Json" Version="13.*" />',
    '  </ItemGroup>',
    '</Project>',
  ].join('\n')
  assert.deepEqual(
    checkDotnetFileText('src/App.csproj', badProj).map(v => v.rule),
    [
      'dotnet-unsafe-blocks-enabled',
      'dotnet-security-analyzer-suppressed',
      'dotnet-wildcard-package-version',
    ],
  )
})

test('checkDotnetProject scans NuGet/MSBuild files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dotnet-'))
  try {
    assert.equal(checkDotnetProject(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(
      path.join(root, 'Directory.Build.props'),
      '<Project><PropertyGroup><Nullable>enable</Nullable></PropertyGroup></Project>\n',
    )
    writeFileSync(
      path.join(root, 'src/App.csproj'),
      '<Project><ItemGroup><PackageReference Include="Serilog" Version="4.0.0" /></ItemGroup></Project>\n',
    )
    assert.equal(runCheckDotnetProjectCli([], root), 0)
    assert.equal(runCheckDotnetProjectCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'nuget.config'),
      '<add key="ClearTextPassword" value="pw" />\n',
    )
    assert.equal(runCheckDotnetProjectCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkDotnetProject().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-dotnet-project.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
