function main(args = process.argv.slice(2)) {
  if (args[0] === '--') {
    args.shift()
  }
  const handlers = { VOWEN_HANDLERS }
  const name = args.shift()
  if (name === 'VOWEN_SNAPSHOT_PROBE') {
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
    // Node 27 includes its executable twice in snapshot argv; older builds
    // include it once. Normalize both forms before dispatching the event.
    const args = process.argv.slice(1)
    if (args[0] === process.execPath) {
      args.shift()
    }
    main(args)
  })
} else {
  main()
}
