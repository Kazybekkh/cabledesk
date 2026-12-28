#!/usr/bin/env bash
set -euo pipefail

MODEL_PATH="${LLAMA_MODEL_PATH:-$HOME/models/qwen2.5-1.5b-instruct-q4_k_m.gguf}"
LLAMA_SERVER="${LLAMA_SERVER:-/tmp/llm/llama-b13741/llama-server}"

if [[ ! -x "$LLAMA_SERVER" ]]; then
  echo "llama-server not found at $LLAMA_SERVER"
  exit 1
fi
if [[ ! -f "$MODEL_PATH" ]]; then
  echo "Model file not found at $MODEL_PATH"
  exit 1
fi

export LD_LIBRARY_PATH="$(dirname "$LLAMA_SERVER"):${LD_LIBRARY_PATH:-}"
exec "$LLAMA_SERVER" -m "$MODEL_PATH" --host 127.0.0.1 --port 8081 -c 4096 -ngl 0 --threads 4 --jinja
