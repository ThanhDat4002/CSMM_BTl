'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const dashboardDir = path.join(repoRoot, 'dashboard');
const firebaseRcPath = path.join(repoRoot, '.firebaserc');
const localServiceAccount = path.join(repoRoot, 'serviceAccount.json');

function fail(message) {
  console.error(`[deploy:web] ${message}`);
  process.exit(1);
}

function readDefaultProject() {
  try {
    const raw = fs.readFileSync(firebaseRcPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed?.projects?.default || null;
  } catch {
    return null;
  }
}

function commandExists(cmd) {
  const result = spawnSync(cmd, ['--version'], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  return result.status === 0;
}

function run(cmd, args, options) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.error) {
    fail(`Failed to run ${cmd}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${cmd} exited with code ${result.status}`);
  }
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function resolveProjectId() {
  const fromArg = process.argv.find((arg) => arg.startsWith('--project='));
  if (fromArg) {
    return fromArg.slice('--project='.length);
  }
  const envProject = process.env.FIREBASE_PROJECT;
  if (envProject) {
    return envProject;
  }
  const rcProject = readDefaultProject();
  if (rcProject) {
    return rcProject;
  }
  fail('Cannot resolve Firebase project. Set --project=<id> or FIREBASE_PROJECT.');
}

function resolveCredentialsPath() {
  const existing = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (existing && fs.existsSync(existing)) {
    return existing;
  }
  if (fs.existsSync(localServiceAccount)) {
    return localServiceAccount;
  }
  fail(
    'No valid GOOGLE_APPLICATION_CREDENTIALS found. ' +
    'Set env var to a valid service-account JSON path.'
  );
}

function main() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const firebaseCmd = process.platform === 'win32' ? 'firebase.cmd' : 'firebase';

  if (!commandExists(npmCmd)) {
    fail(`${npmCmd} is not available in PATH`);
  }
  if (!commandExists(firebaseCmd)) {
    fail(`${firebaseCmd} is not available in PATH`);
  }

  const projectId = resolveProjectId();
  const credentialsPath = resolveCredentialsPath();
  const configRoot = path.join(repoRoot, '.firebase-config-runtime');

  // Recreate runtime config dir to avoid stale/locked configstore files.
  try {
    fs.rmSync(configRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors; we still try to proceed.
  }
  ensureDir(path.join(configRoot, 'configstore'));

  const env = {
    ...process.env,
    CI: '1',
    FIREBASE_SKIP_UPDATE_CHECK: '1',
    NO_UPDATE_NOTIFIER: '1',
    XDG_CONFIG_HOME: configRoot,
    GOOGLE_APPLICATION_CREDENTIALS: credentialsPath,
  };

  console.log(`[deploy:web] Build dashboard for project: ${projectId}`);
  run(npmCmd, ['run', 'build'], { cwd: dashboardDir, env });

  console.log('[deploy:web] Deploy Firebase Hosting...');
  run(firebaseCmd, ['deploy', '--only', 'hosting', '--project', projectId], {
    cwd: repoRoot,
    env,
  });

  console.log('[deploy:web] Done');
}

main();
