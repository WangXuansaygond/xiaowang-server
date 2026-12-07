#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""SSH 助手：密码从环境变量 XW_SSH_PASS 读取，不写入文件。
用法：
  python ssh_exec.py "<powershell 命令>"
  python ssh_exec.py --upload <本地文件> <远程路径>
"""
import os
import sys
import paramiko

HOST = os.environ.get('XW_SSH_HOST', '82.156.233.233')
USER = os.environ.get('XW_SSH_USER', 'Administrator')
PASS = os.environ.get('XW_SSH_PASS', '')

if not PASS:
    print('缺少环境变量 XW_SSH_PASS', file=sys.stderr)
    sys.exit(2)


def connect():
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect(HOST, port=PORT, username=USER, password=PASS,
              timeout=20, banner_timeout=30, auth_timeout=30,
              allow_agent=False, look_for_keys=False)
    return c


def run(cmd):
    c = connect()
    try:
        # Windows OpenSSH 默认 shell 是 cmd.exe，显式调用 powershell
        full = 'powershell -NoProfile -NonInteractive -Command "%s"' % cmd.replace('"', '\\"')
        stdin, stdout, stderr = c.exec_command(full, timeout=600)
        out = stdout.read().decode('utf-8', 'replace')
        err = stderr.read().decode('utf-8', 'replace')
        code = stdout.channel.recv_exit_status()
        if out:
            print(out.rstrip())
        if err:
            print('[STDERR]', err.rstrip(), file=sys.stderr)
        print('[EXIT %d]' % code)
        return code
    finally:
        c.close()


def upload(local, remote):
    c = connect()
    try:
        sftp = c.open_sftp()
        sftp.put(local, remote)
        print('uploaded: %s -> %s (port %d)' % (local, remote, PORT))
        sftp.close()
    finally:
        c.close()


if __name__ == '__main__':
    if len(sys.argv) >= 4 and sys.argv[1] == '--upload':
        sys.exit(upload(sys.argv[2], sys.argv[3]))
    elif len(sys.argv) >= 2:
        sys.exit(run(sys.argv[1]))
    else:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
