import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import test from 'node:test'

import {
  getCrypto,
  getFs,
  getHttp,
  getHttps,
} from '../../../../.vowen/scripts/http-request/shared.mts'

test('getCrypto returns node:crypto module', () => {
  assert.equal(getCrypto(), crypto)
})

test('getFs returns node:fs module', () => {
  assert.equal(getFs(), fs)
})

test('getHttp returns node:http module', () => {
  assert.equal(getHttp(), http)
})

test('getHttps returns node:https module', () => {
  assert.equal(getHttps(), https)
})
