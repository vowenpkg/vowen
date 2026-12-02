// Vowen hook adapter. The dispatcher inlines the catalog runCheck implementation.
function check(args) {
  runCheck(args)
}

if (typeof module !== 'undefined') {
  module.exports = { check }
}
