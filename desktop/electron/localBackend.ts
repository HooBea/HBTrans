import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { LocalBackendDetection, LocalBackendStatus } from './types';

const MAX_LOG_LINES = 200;

export function detectLocalEngine(
  engineDir: string,
  pythonOverride?: string,
): LocalBackendDetection {
  const cleanDir = (engineDir || '').trim();
  if (!cleanDir) {
    return {
      available: false,
      engineDir: '',
      pythonPath: '',
      serverScriptPath: '',
      reason: '未配置本机引擎目录',
    };
  }
  if (!fs.existsSync(cleanDir)) {
    return {
      available: false,
      engineDir: cleanDir,
      pythonPath: '',
      serverScriptPath: '',
      reason: `目录不存在: ${cleanDir}`,
    };
  }

  const serverScriptPath = path.join(cleanDir, 'run_server.py');
  const scriptExists = fs.existsSync(serverScriptPath);

  const pythonCandidates = [
    (pythonOverride || '').trim(),
    path.join(cleanDir, '.venv', 'Scripts', 'python.exe'),
    path.join(cleanDir, '.venv', 'bin', 'python'),
    path.join(cleanDir, 'venv', 'Scripts', 'python.exe'),
    path.join(cleanDir, 'venv', 'bin', 'python'),
  ].filter(Boolean);

  let pythonPath = '';
  for (const cand of pythonCandidates) {
    if (fs.existsSync(cand)) {
      pythonPath = cand;
      break;
    }
  }

  if (!scriptExists) {
    return {
      available: false,
      engineDir: cleanDir,
      pythonPath,
      serverScriptPath,
      reason: '未找到 run_server.py（请确认已部署 HBTrans 服务端）',
    };
  }

  if (!pythonPath) {
    return {
      available: false,
      engineDir: cleanDir,
      pythonPath: '',
      serverScriptPath,
      reason: '未在 .venv 中找到 Python 可执行文件',
    };
  }

  return {
    available: true,
    engineDir: cleanDir,
    pythonPath,
    serverScriptPath,
  };
}

function probeHealth(url: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = http.get(`${url.replace(/\/+$/, '')}/api/v1/health`, { timeout: timeoutMs }, (res) => {
        res.resume();
        resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    } catch {
      resolve(false);
    }
  });
}

export class LocalBackendManager extends EventEmitter {
  private proc: ChildProcess | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private status: LocalBackendStatus = {
    state: 'stopped',
    pid: null,
    url: 'http://127.0.0.1:18765',
    engineDir: '',
    logs: [],
    lastError: null,
  };

  getStatus(): LocalBackendStatus {
    return {
      ...this.status,
      logs: [...this.status.logs],
    };
  }

  private pushLog(line: string) {
    const trimmed = line.replace(/\r$/, '');
    if (!trimmed) return;
    this.status.logs.push(trimmed);
    if (this.status.logs.length > MAX_LOG_LINES) {
      this.status.logs.splice(0, this.status.logs.length - MAX_LOG_LINES);
    }
  }

  private emitStatus() {
    this.emit('status', this.getStatus());
  }

  private clearPoll() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async start(
    engineDir: string,
    host = '127.0.0.1',
    port = 18765,
    pythonOverride?: string,
  ): Promise<LocalBackendStatus> {
    if (this.proc && (this.status.state === 'starting' || this.status.state === 'running')) {
      return this.getStatus();
    }

    const url = `http://${host}:${port}`;
    const alreadyUp = await probeHealth(url, 1200);
    if (alreadyUp) {
      this.status = {
        state: 'running',
        pid: null,
        url,
        engineDir,
        logs: [...this.status.logs, `[HBTrans] 检测到 ${url} 已有运行中的本机服务`],
        lastError: null,
      };
      this.emitStatus();
      return this.getStatus();
    }

    const detected = detectLocalEngine(engineDir, pythonOverride);
    if (!detected.available) {
      this.status = {
        state: 'error',
        pid: null,
        url,
        engineDir,
        logs: [...this.status.logs, `[HBTrans] 无法启动: ${detected.reason || '环境检测失败'}`],
        lastError: detected.reason || '环境检测失败',
      };
      this.emitStatus();
      return this.getStatus();
    }

    this.status = {
      state: 'starting',
      pid: null,
      url,
      engineDir: detected.engineDir,
      logs: [`[HBTrans] 正在启动本机引擎: ${detected.pythonPath} ${detected.serverScriptPath}`],
      lastError: null,
    };
    this.emitStatus();

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      HBTRANS_HOST: host,
      HBTRANS_PORT: String(port),
    };

    const child = spawn(detected.pythonPath, [detected.serverScriptPath, '--host', host, '--port', String(port)], {
      cwd: detected.engineDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.proc = child;
    this.status.pid = child.pid ?? null;
    this.emitStatus();

    const handleChunk = (buf: Buffer) => {
      const text = buf.toString('utf-8');
      for (const line of text.split(/\n/)) {
        this.pushLog(line);
      }
      this.emitStatus();
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    child.on('error', (err) => {
      this.clearPoll();
      this.proc = null;
      this.status.state = 'error';
      this.status.pid = null;
      this.status.lastError = err.message;
      this.pushLog(`[HBTrans] 启动异常: ${err.message}`);
      this.emitStatus();
    });

    child.on('exit', (code, signal) => {
      this.clearPoll();
      const wasStarting = this.status.state === 'starting';
      this.proc = null;
      this.status.pid = null;
      if (this.status.state !== 'stopped') {
        if (wasStarting && code !== 0) {
          this.status.state = 'error';
          this.status.lastError = `进程提前退出 (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
        } else {
          this.status.state = 'stopped';
        }
      }
      this.pushLog(`[HBTrans] 本机引擎已退出 (code=${code ?? 'null'})`);
      this.emitStatus();
    });

    let attempts = 0;
    this.clearPoll();
    this.pollTimer = setInterval(async () => {
      attempts += 1;
      const healthy = await probeHealth(url, 1000);
      if (healthy) {
        this.clearPoll();
        if (this.proc === child) {
          this.status.state = 'running';
          this.status.lastError = null;
          this.pushLog(`[HBTrans] 本机引擎就绪: ${url}`);
          this.emitStatus();
        }
      } else if (attempts >= 45) {
        this.clearPoll();
        if (this.status.state === 'starting') {
          this.status.state = 'error';
          this.status.lastError = '等待服务启动超时（45秒），请检查日志输出';
          this.emitStatus();
        }
      }
    }, 1000);

    return this.getStatus();
  }

  async stop(): Promise<LocalBackendStatus> {
    this.clearPoll();
    const child = this.proc;
    this.status.state = 'stopped';
    this.status.lastError = null;

    if (!child) {
      this.status.pid = null;
      this.emitStatus();
      return this.getStatus();
    }

    const pid = child.pid;
    this.proc = null;
    this.status.pid = null;
    this.pushLog('[HBTrans] 正在停止本机引擎...');
    this.emitStatus();

    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('exit', done);
      try {
        if (process.platform === 'win32' && pid) {
          spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        resolve();
      }
      setTimeout(resolve, 2500);
    });

    return this.getStatus();
  }
}
