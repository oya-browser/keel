# A Windows computer with no developer tools: hide them, install the app, click through it.
param([string]$Which)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$root = (Get-Location).Path; $shots = "$root\shots"; $drv = 'C:\drv'
New-Item -ItemType Directory -Force $shots, $drv | Out-Null
Copy-Item (Get-Command node).Source "$drv\node.exe"
Copy-Item "$root\.github\first-run\*.mjs" $drv
if ($Which -eq 'published') { curl.exe -fsSL -o "$drv\setup.exe" https://github.com/oya-browser/keel-releases/releases/download/v0.4.166/OyaFactory-setup.exe }
else { Copy-Item "$root\app\setup.exe" "$drv\setup.exe" }
foreach ($d in 'C:\Program Files\Git','C:\Program Files\nodejs','C:\Program Files\GitHub CLI','C:\hostedtoolcache','C:\ProgramData\chocolatey','C:\msys64','C:\Strawberry','C:\npm','C:\Program Files\PowerShell') {
  if (Test-Path $d) { try { Rename-Item $d "$(Split-Path $d -Leaf).hidden" } catch { "could not hide $d" } } }
Remove-Item "$env:USERPROFILE\.gitconfig" -ErrorAction SilentlyContinue
$path = 'C:\Windows\system32;C:\Windows;C:\Windows\System32\Wbem;C:\Windows\System32\WindowsPowerShell\v1.0\;C:\Windows\System32\OpenSSH\'
[Environment]::SetEnvironmentVariable('Path', $path, 'Machine'); [Environment]::SetEnvironmentVariable('Path', "$env:LOCALAPPDATA\Microsoft\WindowsApps", 'User')
$keep = 'SystemRoot','SystemDrive','USERPROFILE','USERNAME','USERDOMAIN','COMPUTERNAME','APPDATA','LOCALAPPDATA','TEMP','TMP','ComSpec','PATHEXT','ProgramFiles','ProgramFiles(x86)','ProgramData','ProgramW6432','CommonProgramFiles','HOMEDRIVE','HOMEPATH','PUBLIC','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','OS','windir','ALLUSERSPROFILE'
Get-ChildItem env: | Where-Object { $keep -notcontains $_.Name -and $_.Name -ne 'Path' } | ForEach-Object { Remove-Item "env:$($_.Name)" -ErrorAction SilentlyContinue }
$env:Path = $path
"tools left: " + (('git','node','npm','gh','make','python','bun','pnpm','claude','codex','curl' | Where-Object { Get-Command $_ -CommandType Application -ErrorAction SilentlyContinue }) -join ' ')
$t = Get-Date; $p = Start-Process "$drv\setup.exe" -ArgumentList '/S' -Wait -PassThru
"install exit $($p.ExitCode) in $([int]((Get-Date)-$t).TotalSeconds)s"
$exe = Get-ChildItem $env:LOCALAPPDATA -Recurse -Filter keel-desktop.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $exe) { throw 'the app was not installed' }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
$app = Start-Process $exe.FullName -PassThru
Remove-Item env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$ErrorActionPreference = 'Continue'
& "$drv\node.exe" "$drv\flow.mjs" windows $shots; $code = $LASTEXITCODE
$app.CloseMainWindow() | Out-Null; Start-Sleep 12
"still running after closing the window: " + ((Get-Process keel*,claude*,codex*,agy*,opencode* -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ' ')
Get-ChildItem "$env:USERPROFILE\.keel\tools" -Recurse -Depth 1 -ErrorAction SilentlyContinue | ForEach-Object FullName
$git = "$env:USERPROFILE\.keel\tools\last\git\cmd\git.exe"
if (Test-Path $git) { Get-ChildItem "$env:USERPROFILE\Dev\KeelWorkspace" -Directory | ForEach-Object { "== $($_.Name)"; & $git -C $_.FullName log --format='%h <%ae> %s'; & $git -C $_.FullName status --short } } else { 'no git of ours' }
exit $code
