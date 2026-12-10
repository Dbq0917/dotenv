const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const t = require('tap')

const dotenv = require('../lib/main')

const root = path.resolve(__dirname, '..')

function tempDir (ct) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotenv-injection-'))
  ct.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function ref (name) {
  return '$' + '{' + name + '}'
}

function assertParserRegression (ct, label, src, expected) {
  for (const fast of [false, true]) {
    ct.same(
      dotenv.parse(src, { fast }),
      expected,
      `${label} (${fast ? 'fast' : 'classic'})`
    )
  }
}

t.test('injected values survive URL fragments and variable expansion', ct => {
  const src = [
    'API_HOST=https://api.example.com',
    'PAY_URL=' + ref('API_HOST') + '/pay',
    'RETURN_URL=https://shop.example.com/#/payment/callback',
    'NESTED=' + ref('PAY_URL') + '?source=' + ref('API_HOST'),
    'UNKNOWN=' + ref('MISSING') + '/path'
  ].join('\n')

  assertParserRegression(ct, 'URL and expansion', src, {
    API_HOST: 'https://api.example.com',
    PAY_URL: 'https://api.example.com/pay',
    RETURN_URL: 'https://shop.example.com/#/payment/callback',
    NESTED: 'https://api.example.com/pay?source=https://api.example.com',
    UNKNOWN: ref('MISSING') + '/path'
  })
  ct.end()
})

t.test('PEM values keep escaped newlines while ordinary values still expand them', ct => {
  const src = [
    'PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n"',
    'ORDINARY="line one\\nline two"'
  ].join('\n')

  assertParserRegression(ct, 'escaped newlines', src, {
    PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n',
    ORDINARY: 'line one\nline two'
  })
  ct.end()
})

t.test('config resolves expansion and keeps the first duplicate assignment', ct => {
  const dir = tempDir(ct)
  const envPath = path.join(dir, '.env')
  const processEnv = {}
  fs.writeFileSync(envPath, [
    'API_HOST=https://api.example.com',
    'FEATURE_ENABLED=true',
    'FEATURE_ENABLED=false',
    'PAY_URL=' + ref('API_HOST') + '/pay',
    'PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n"',
    'RETURN_URL=https://shop.example.com/#/payment/callback'
  ].join('\n'))

  const result = dotenv.config({ path: envPath, processEnv, quiet: true })

  ct.equal(result.error, undefined)
  ct.same(processEnv, {
    API_HOST: 'https://api.example.com',
    FEATURE_ENABLED: 'true',
    PAY_URL: 'https://api.example.com/pay',
    PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n',
    RETURN_URL: 'https://shop.example.com/#/payment/callback'
  })
  ct.end()
})

t.test('42 environment files inject every key with its own value', ct => {
  const dir = tempDir(ct)
  const expected = {}

  for (let i = 1; i <= 42; i++) {
    const envName = `ENV_${String(i).padStart(2, '0')}`
    const envPath = path.join(dir, `.env.${envName}`)
    const host = `https://${envName.toLowerCase()}.example.com`
    const value = `${envName}_VALUE_${i}`
    fs.writeFileSync(envPath, [
      `API_HOST=${host}`,
      'PAY_URL=' + ref('API_HOST') + '/pay',
      `CALLBACK_URL=${host}/#/callback`,
      `PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n${envName}\\n-----END PRIVATE KEY-----\\n"`,
      'FEATURE_SWITCH=true',
      'FEATURE_SWITCH=false',
      `ENV_VALUE=${value}`
    ].join('\n'))

    const processEnv = {}
    const result = dotenv.config({ path: envPath, processEnv, quiet: true })
    ct.equal(result.error, undefined, `${envName} loads`)
    ct.same(processEnv, {
      API_HOST: host,
      PAY_URL: `${host}/pay`,
      CALLBACK_URL: `${host}/#/callback`,
      PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\\n${envName}\\n-----END PRIVATE KEY-----\\n`,
      FEATURE_SWITCH: 'true',
      ENV_VALUE: value
    }, `${envName} values match`)
    expected[envName] = value
  }

  ct.equal(Object.keys(expected).length, 42)
  ct.end()
})

t.test('twelve packaged environments start without crashing', ct => {
  const dir = tempDir(ct)
  const child = [
    'const dotenv = require(\'./dist/index.cjs\')',
    'const envPath = process.argv[1]',
    'const env = {}',
    'const result = dotenv.config({ path: envPath, processEnv: env, quiet: true })',
    'if (result.error) throw result.error',
    'if (env.API_HOST !== process.argv[2]) process.exit(2)',
    'if (!env.PAY_URL.endsWith(\'/pay\')) process.exit(3)',
    'if (!env.RETURN_URL.includes(\'#/callback\')) process.exit(4)',
    'if (env.PRIVATE_KEY.includes(String.fromCharCode(10))) process.exit(5)',
    'if (env.FEATURE_ENABLED !== \'true\') process.exit(6)'
  ].join(';')

  for (let i = 1; i <= 12; i++) {
    const host = `https://pack-${i}.example.com`
    const envPath = path.join(dir, `.env.pack-${i}`)
    fs.writeFileSync(envPath, [
      `API_HOST=${host}`,
      'PAY_URL=' + ref('API_HOST') + '/pay',
      `RETURN_URL=${host}/#/callback`,
      'PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n"',
      'FEATURE_ENABLED=true',
      'FEATURE_ENABLED=false'
    ].join('\n'))

    const result = cp.spawnSync(process.execPath, ['-e', child, envPath, host], {
      cwd: root,
      encoding: 'utf8'
    })
    ct.equal(result.status, 0, `pack ${i} starts: ${result.stderr}`)
  }
  ct.end()
})
