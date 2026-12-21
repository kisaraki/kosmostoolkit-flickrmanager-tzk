#!/bin/zsh
set -eu
cd "${0:A:h}"
export OLLAMA_NO_CLOUD=1
export OLLAMA_HOST=127.0.0.1:11434
server_pid=''
stop_local_server() {
  if [[ -n "$server_pid" ]]; then
    kill -TERM "$server_pid" 2>/dev/null || true
  fi
}
trap stop_local_server EXIT
trap 'exit 1' HUP INT TERM
ready() {
  /usr/bin/curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:11434/api/version >/dev/null 2>&1
}
if ! ready; then
  tool=/opt/homebrew/bin/ollama
  if [[ ! -x "$tool" ]]; then tool=/usr/local/bin/ollama; fi
  if [[ ! -x "$tool" ]]; then
    print '請先透過 Homebrew 安裝 Ollama。'
    exit 1
  fi
  print '正在啟動本機模型服務，使用期間請保留這個視窗。'
  "$tool" serve >/dev/null 2>&1 &
  server_pid=$!
  for i in {1..40}; do
    if ready; then break; fi
    sleep 0.25
  done
fi
if ! ready; then print '本機模型服務尚未就緒，請檢查 Ollama。'; exit 1; fi
print '本機模型服務已就緒。結束 Frame Jury 後會自動停止這次啟動的服務。'
/usr/bin/open -W "./Frame Jury.app"
