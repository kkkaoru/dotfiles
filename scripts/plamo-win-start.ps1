param([switch]$InstallTask)
# Serve my-win's PLaMo 3 Translate from the PlamoTranslateStart scheduled task, so the server owns
# its lifetime instead of an SSH session. The RX 6900 XT (RDNA 2) runs the Vulkan backend with
# every layer offloaded (wave32, integer dot product, fp16). Flash attention is off: on this GPU
# its shader is ~10x slower than the normal path on 400-800-token prompts (pp 8099 vs 795 tok/s).
# Eight slots let the Pi plugin's concurrent requests batch (8-request burst 538 ms -> 253 ms);
# 40960 context is 5120 per slot, enough for the plugin's 1500-char prompt plus its 4096-token cap,
# and 126 MB less VRAM than 65536 at the same speed (839 vs 965 MB). Six threads match the Ryzen
# 5 3600's physical cores. After 60 s without a task the server sleeps: the model and KV cache leave
# GPU memory (2 MB), and the next request wakes it in ~2.4 s.
$ErrorActionPreference = 'Stop'
$task = 'PlamoTranslateStart'
$data = Join-Path $env:USERPROFILE '.local\share\plamo-translate'
$server = Join-Path $data 'llama.cpp\llama-server.exe'
$model = Join-Path $data 'plamo-3-translate-0.8b-Q4_K_M.gguf'
$state = Join-Path $env:USERPROFILE '.local\state\plamo-translate'
$log = Join-Path $state 'serve.log'

if ($InstallTask) {
  $script = $MyInvocation.MyCommand.Path
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
  $logon = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $logon -Settings $settings `
    -Description 'Serve my-win PLaMo translate on the Radeon GPU (llama.cpp Vulkan, port 18555)' -Force | Out-Null
  "registered $task"
  exit 0
}

New-Item -ItemType Directory -Force -Path $state | Out-Null
if (-not (Test-Path $server) -or -not (Test-Path $model)) {
  "$(Get-Date -Format o) missing $server or $model; run scripts/setup-plamo-translate.sh" | Out-File -FilePath $log -Append -Encoding utf8
  exit 1
}
"$(Get-Date -Format o) serving $model" | Out-File -FilePath $log -Append -Encoding utf8
# cmd.exe appends llama-server's stderr to the log without PowerShell 5.1's NativeCommandError noise.
$ErrorActionPreference = 'Continue'
& cmd.exe /c "`"$server`" -m `"$model`" -c 40960 --host 127.0.0.1 --port 18555 -ngl 99 -fa off -t 6 -np 8 --no-webui --sleep-idle-seconds 60 >> `"$log`" 2>&1"
