import { spawn, type ChildProcess } from 'node:child_process';

export interface TunnelConfig {
  host: string;
  identityFile?: string;
}

export class Tunnel {
  private process?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly config: TunnelConfig) {}

  start() {
    if (this.closed || this.process) return;
    const args = [
      '-nNT',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ConnectTimeout=6',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=2',
      '-L',
      '127.0.0.1:11935:10.77.42.1:1935',
      '-L',
      '127.0.0.1:18080:10.77.42.1:8080',
      '-L',
      '127.0.0.1:18081:10.77.42.2:8080',
    ];
    if (this.config.identityFile)
      args.push('-o', 'IdentitiesOnly=yes', '-i', this.config.identityFile);
    const connection = spawn('ssh', [...args, '--', this.config.host], {
      windowsHide: true,
      stdio: 'ignore',
    });
    this.process = connection;
    connection.on('error', () => undefined);
    connection.once('close', () => {
      if (this.process === connection) this.process = undefined;
      if (!this.closed) {
        this.timer = setTimeout(() => this.start(), 3000);
        this.timer.unref();
      }
    });
  }

  stop() {
    this.closed = true;
    clearTimeout(this.timer);
    this.process?.kill();
  }
}
