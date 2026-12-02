/**
 * @file Pass 56 (Loops 1,101–1,120) authored-source Code-is-Law invariants:
 *   `WeakRef`/`FinalizationRegistry`/`Proxy`/`Reflect`/`Object.definePropert*`
 *   primitive-target `TypeError` guards and discarded `WeakRef`/
 *   `FinalizationRegistry`/`DOMException` allocation statements.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass56SourceInvariantRuleId =
  | 'no-new-weakref-primitive'
  | 'no-new-finalization-registry-non-fn'
  | 'no-new-proxy-primitive-target'
  | 'no-new-proxy-primitive-handler'
  | 'no-proxy-revocable-primitive-target'
  | 'no-reflect-get-primitive-target'
  | 'no-reflect-set-primitive-target'
  | 'no-reflect-has-primitive-target'
  | 'no-reflect-ownkeys-primitive-target'
  | 'no-reflect-getprototypeof-primitive'
  | 'no-reflect-construct-non-fn'
  | 'no-reflect-defineproperty-primitive'
  | 'no-reflect-getownpropdesc-primitive'
  | 'no-reflect-isextensible-primitive'
  | 'no-reflect-preventextensions-primitive'
  | 'no-object-defineproperty-primitive'
  | 'no-object-defineproperties-primitive'
  | 'no-unused-new-weakref-stmt'
  | 'no-unused-new-finalization-registry-stmt'
  | 'no-unused-new-dom-exception-stmt'

export interface Pass56SourceInvariantRule {
  readonly id: Pass56SourceInvariantRuleId
  readonly category: SourceInvariantCategory
  readonly pattern: RegExp
  readonly message: string
  readonly target: SourceInvariantTarget
  readonly matchComments: boolean
  readonly allowCommentInside: boolean
  readonly allowStringStart: boolean
  readonly autoFixable: boolean
  readonly fileFilter: ((relPath: string) => boolean) | undefined
}

function defPass56Rule(
  id: Pass56SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
): Pass56SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart: false,
    autoFixable: false,
    fileFilter: undefined,
  }
}

export const PASS56_SOURCE_INVARIANT_RULES: readonly Pass56SourceInvariantRule[] =
  [
    defPass56Rule(
      'no-new-weakref-primitive',
      'error-hygiene',
      /\bnew\s+WeakRef\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`new WeakRef()` requires an object or unregistered symbol (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-new-finalization-registry-non-fn',
      'error-hygiene',
      /\bnew\s+FinalizationRegistry\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`new FinalizationRegistry()` requires a callable cleanup callback (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-new-proxy-primitive-target',
      'error-hygiene',
      /\bnew\s+Proxy\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`new Proxy()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-new-proxy-primitive-handler',
      'error-hygiene',
      /\bnew\s+Proxy\s*\([^,\n]+,\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`new Proxy()` handler must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-proxy-revocable-primitive-target',
      'error-hygiene',
      /\bProxy\.revocable\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Proxy.revocable()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-get-primitive-target',
      'error-hygiene',
      /\bReflect\.get\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.get()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-set-primitive-target',
      'error-hygiene',
      /\bReflect\.set\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.set()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-has-primitive-target',
      'error-hygiene',
      /\bReflect\.has\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.has()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-ownkeys-primitive-target',
      'error-hygiene',
      /\bReflect\.ownKeys\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`Reflect.ownKeys()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-getprototypeof-primitive',
      'error-hygiene',
      /\bReflect\.getPrototypeOf\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`Reflect.getPrototypeOf()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-construct-non-fn',
      'error-hygiene',
      /\bReflect\.construct\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.construct()` target must be a constructor (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-defineproperty-primitive',
      'error-hygiene',
      /\bReflect\.defineProperty\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.defineProperty()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-getownpropdesc-primitive',
      'error-hygiene',
      /\bReflect\.getOwnPropertyDescriptor\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Reflect.getOwnPropertyDescriptor()` target must be an object (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-isextensible-primitive',
      'error-hygiene',
      /\bReflect\.isExtensible\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`Reflect.isExtensible()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-reflect-preventextensions-primitive',
      'error-hygiene',
      /\bReflect\.preventExtensions\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`Reflect.preventExtensions()` target must be an object (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-object-defineproperty-primitive',
      'error-hygiene',
      /\bObject\.defineProperty\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Object.defineProperty()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-object-defineproperties-primitive',
      'error-hygiene',
      /\bObject\.defineProperties\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`Object.defineProperties()` target must be an object (throws `TypeError` on primitives).',
      'code-with-strings',
    ),
    defPass56Rule(
      'no-unused-new-weakref-stmt',
      'v8-perf',
      /^[ \t]*new\s+WeakRef\s*\([^)\n]+\)\s*;?[ \t]*$/mu,
      'Remove discarded `new WeakRef()` allocation statement.',
    ),
    defPass56Rule(
      'no-unused-new-finalization-registry-stmt',
      'v8-perf',
      /^[ \t]*new\s+FinalizationRegistry\s*\([^)\n]+\)\s*;?[ \t]*$/mu,
      'Remove discarded `new FinalizationRegistry()` allocation statement.',
    ),
    defPass56Rule(
      'no-unused-new-dom-exception-stmt',
      'v8-perf',
      /^[ \t]*new\s+DOMException\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new DOMException()` allocation statement (did you mean `throw`?).',
    ),
  ] as const

export const PASS56_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass56SourceInvariantRuleId, string>
> = Object.freeze({
  'no-new-weakref-primitive':
    'Prevents `TypeError` from primitive targets in `new WeakRef()`',
  'no-new-finalization-registry-non-fn':
    'Prevents `TypeError` from non-callable callbacks in `new FinalizationRegistry()`',
  'no-new-proxy-primitive-target':
    'Prevents `TypeError` from primitive targets in `new Proxy()`',
  'no-new-proxy-primitive-handler':
    'Prevents `TypeError` from primitive handlers in `new Proxy()`',
  'no-proxy-revocable-primitive-target':
    'Prevents `TypeError` from primitive targets in `Proxy.revocable()`',
  'no-reflect-get-primitive-target':
    'Prevents `TypeError` from primitive targets in `Reflect.get()`',
  'no-reflect-set-primitive-target':
    'Prevents `TypeError` from primitive targets in `Reflect.set()`',
  'no-reflect-has-primitive-target':
    'Prevents `TypeError` from primitive targets in `Reflect.has()`',
  'no-reflect-ownkeys-primitive-target':
    'Prevents `TypeError` from primitive targets in `Reflect.ownKeys()`',
  'no-reflect-getprototypeof-primitive':
    'Prevents `TypeError` from primitive targets in `Reflect.getPrototypeOf()`',
  'no-reflect-construct-non-fn':
    'Prevents `TypeError` from primitive constructors in `Reflect.construct()`',
  'no-reflect-defineproperty-primitive':
    'Prevents `TypeError` from primitive targets in `Reflect.defineProperty()`',
  'no-reflect-getownpropdesc-primitive':
    'Prevents `TypeError` from primitive targets in `Reflect.getOwnPropertyDescriptor()`',
  'no-reflect-isextensible-primitive':
    'Prevents `TypeError` from primitive targets in `Reflect.isExtensible()`',
  'no-reflect-preventextensions-primitive':
    'Prevents `TypeError` from primitive targets in `Reflect.preventExtensions()`',
  'no-object-defineproperty-primitive':
    'Prevents `TypeError` from primitive targets in `Object.defineProperty()`',
  'no-object-defineproperties-primitive':
    'Prevents `TypeError` from primitive targets in `Object.defineProperties()`',
  'no-unused-new-weakref-stmt':
    'Removes discarded `new WeakRef()` allocation statements',
  'no-unused-new-finalization-registry-stmt':
    'Removes discarded `new FinalizationRegistry()` allocation statements',
  'no-unused-new-dom-exception-stmt':
    'Catches discarded `new DOMException()` missing `throw`',
})
