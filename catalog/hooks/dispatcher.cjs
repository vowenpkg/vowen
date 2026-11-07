function main() {
  const args = process.argv.slice(
    require('node:v8').startupSnapshot.isBuildingSnapshot() ? 1 : 2,
  )
  if (args[0] === '--') {
    args.shift()
  }
  const handlers = { VOWEN_HANDLERS }
  const name = args.shift()
  if (name === '--vowen-snapshot-probe') {
    process.stdout.write('VOWEN_SNAPSHOT_OK\n')
    return
  }
  if (!Object.hasOwn(handlers, name)) {
    throw new Error('Unknown Vowen hook: ' + name)
  }
  handlers[name](args)
}
if (require('node:v8').startupSnapshot.isBuildingSnapshot()) {
  require('node:v8').startupSnapshot.setDeserializeMainFunction(() => {
    // Snapshot launches have no script argument. Normalize for main().
    process.argv.splice(1, 0, 'vowen-hook')
    main()
  })
} else {
  main()
}
