// @file Re-exports the keel's positional-argument parser from
//   @fleet/lib/shell/command-args so every hook that imports this
//   module keeps working unchanged. See that module's doc comment for the
//   value-flag rationale.
export {
  GH_VALUE_FLAGS,
  GIT_VALUE_FLAGS,
  NPM_VALUE_FLAGS,
  positionalArgs,
} from '@fleet/lib-stable/shell/command-args'
