#!/bin/bash
# Measure a dev server's settled RSS as the median of 10 one-second samples.
#
# usage: measure-dev.sh <label> <port> <env assignments...> -- <command...>
# example:
#   measure-dev.sh "baseline" 5311 PORT=5311 -- bun --smol --bun x vite dev --port 5311 --strictPort
#   measure-dev.sh "forceRAM" 5311 BUN_JSC_forceRAMSize=268435456 PORT=5311 -- bun --smol --bun x vite dev --port 5311 --strictPort
#
# The command must start a server that listens on <port>. Two pages are requested
# first so the module graph is warm; then RSS is sampled and the median printed.
set -u
label=$1; port=$2; shift 2
envs=(); while [ "$1" != "--" ]; do envs+=("$1"); shift; done; shift

log=$(mktemp /tmp/measure-dev.XXXXXX.log)
env "${envs[@]}" "$@" > "$log" 2>&1 &

code=""
for i in $(seq 1 160); do
	code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$port/" 2>/dev/null)
	[ "$code" = "200" ] && break
	sleep 0.25
done
if [ "$code" != "200" ]; then
	echo "$label: FAILED (HTTP $code) - log: $log"
	exit 1
fi
curl -s -o /dev/null "http://localhost:$port/"
curl -s -o /dev/null "http://localhost:$port/changelog"
sleep 2

pid=$(ss -ltnp 2>/dev/null | grep ":$port " | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
if [ -z "$pid" ]; then
	echo "$label: FAILED (no listener pid on port $port)"
	exit 1
fi

samples=""
for i in $(seq 1 10); do
	samples="$samples $(($(ps -o rss= -p "$pid" | tr -d ' ') / 1024))"
	sleep 1
done
median=$(echo $samples | tr ' ' '\n' | sort -n | sed -n '5,6p' | awk '{t+=$1} END {printf "%.0f", t/NR}')
echo "$label: median ${median} MB  (samples:$samples)"

kill "$pid" 2>/dev/null
sleep 2
rm -f "$log"
