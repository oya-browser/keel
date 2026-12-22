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
foreach ($hive in 'HKCU:','HKLM:') { $k = "$hive\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"; New-Item $k -Force | Out-Null; New-ItemProperty $k -Name 'keel-desktop.exe' -Value '--remote-debugging-port=9222' -Force | Out-Null }
$app = Start-Process $exe.FullName -PassThru
Start-Sleep 15
"app alive: $(-not $app.HasExited) exit: $($app.ExitCode) window: '$((Get-Process -Id $app.Id -ErrorAction SilentlyContinue).MainWindowTitle)'"
"webview: " + ((Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 1).CommandLine)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $b.Width, $b.Height
[Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save("$shots\00-desktop.png")
Get-WinEvent -FilterHashtable @{LogName='Application'; Level=2; StartTime=$t} -ErrorAction SilentlyContinue | Select-Object -First 3 | ForEach-Object { $_.Message }
Remove-Item env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$ErrorActionPreference = 'Continue'
& "$drv\node.exe" "$drv\flow.mjs" windows $shots; $code = $LASTEXITCODE
$app.CloseMainWindow() | Out-Null; Start-Sleep 12
"still running after closing the window: " + ((Get-Process keel*,claude*,codex*,agy*,opencode* -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ' ')
Get-ChildItem "$env:USERPROFILE\.keel\tools" -Recurse -Depth 1 -ErrorAction SilentlyContinue | ForEach-Object FullName
$git = Get-ChildItem $env:USERPROFILE -Recurse -Force -Filter git.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\cmd\\git.exe$' } | Select-Object -First 1 -ExpandProperty FullName
"git used: $git"
if ($git) { Get-ChildItem "$env:USERPROFILE\Dev\KeelWorkspace" -Directory | ForEach-Object { "== $($_.Name)"; & $git -C $_.FullName log --format='%h <%ae> %s'; & $git -C $_.FullName status --short } } else { 'no git of ours' }
exit $code
