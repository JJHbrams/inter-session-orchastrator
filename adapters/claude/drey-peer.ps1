$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$request=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DreyPeerNative {
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] public static extern IntPtr CreateFileW(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool WriteFile(IntPtr pipe,byte[] data,uint length,out uint written,IntPtr overlapped);
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct PROCESSENTRY32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID, pcPriClassBase, dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szExeFile; }
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 entry);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 entry);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
}
'@
function Result([hashtable]$value){ [Console]::Out.Write(($value|ConvertTo-Json -Compress)); exit }
function Fail([string]$code,[string]$reason,[string]$state=$null){$r=@{ok=$false;reasonCode=$code;reason=$reason};if($state){$r.state=$state};Result $r}
function Property($row,[string[]]$names){foreach($name in $names){$p=$row.PSObject.Properties[$name];if($p -and $null -ne $p.Value){return [string]$p.Value}};return $null}
function Find-Record($config,$sessionId,$expectedPid){
 $path=Join-Path (Join-Path $config 'sessions') ([string]$expectedPid+'.json')
 try{$row=[IO.File]::ReadAllText($path,[Text.Encoding]::UTF8)|ConvertFrom-Json}catch{return $null}
 if((Property $row @('sessionId')) -ine $sessionId -or (Property $row @('pid')) -ne [string]$expectedPid){return $null}
 return @{row=$row;path=$path}
}
function Verify-Process($targetPid,$expectedStart){
 try{$p=[Diagnostics.Process]::GetProcessById([int]$targetPid)}catch{return $false}
 $start=$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
 if($expectedStart -and $start -ne [string]$expectedStart){return $false}
 if($p.Name -notmatch '^claude(\.exe)?$'){return $false}
 $snapshot=[DreyPeerNative]::CreateToolhelp32Snapshot(2,0);if($snapshot -eq [IntPtr](-1)){return $false}
 try {
  $parents=@{};$names=@{};$entry=New-Object DreyPeerNative+PROCESSENTRY32;$entry.dwSize=[Runtime.InteropServices.Marshal]::SizeOf($entry)
  if([DreyPeerNative]::Process32First($snapshot,[ref]$entry)){do{$parents[[int]$entry.th32ProcessID]=[int]$entry.th32ParentProcessID;$names[[int]$entry.th32ProcessID]=$entry.szExeFile;$entry=New-Object DreyPeerNative+PROCESSENTRY32;$entry.dwSize=[Runtime.InteropServices.Marshal]::SizeOf($entry)}while([DreyPeerNative]::Process32Next($snapshot,[ref]$entry))}
  $current=[int]$targetPid;for($i=0;$i -lt 16 -and $current;$i++){
   if($names[$current] -ieq 'DreyBrowser.exe'){
    try{$parent=[Diagnostics.Process]::GetProcessById($current);if($parent.StartTime.ToUniversalTime().ToFileTimeUtc() -le [Int64]$start){return @{start=$start}}}catch{}
    return $false
   };$current=$parents[$current]
  }
 } finally {[DreyPeerNative]::CloseHandle($snapshot)|Out-Null};return $false
}
function Locate($config,$sessionId,$cwd,$expectedPid){
 $found=Find-Record $config $sessionId $expectedPid;if(!$found){return $null};$row=$found.row
 $targetPid=[int](Property $row @('pid'));$pipe=Property $row @('messagingSocketPath')
 if(!$targetPid -or !$pipe -or $pipe -notmatch '^\\\\\.\\pipe\\LOCAL\\cc-msg-[0-9a-f]{32}$'){return $null}
 if((Property $row @('status')) -ne 'idle'){return $null}
 if((Property $row @('entrypoint')) -ne 'sdk-cli' -or (Property $row @('kind')) -ne 'interactive' -or (Property $row @('peerProtocol')) -ne '1'){return $null}
 if((Property $row @('cwd')) -ne $cwd){return $null}
 $ft=Property $row @('procStart');if(!$ft -or !(Verify-Process $targetPid $ft)){return $null}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$hash=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($pipe.ToLowerInvariant()))).Replace('-','').ToLowerInvariant()}
 finally{$sha.Dispose()}
 $keyPath=Join-Path (Split-Path -Parent $found.path) ($targetPid.ToString()+'.'+$hash+'.key')
 if(!(Test-Path -LiteralPath $keyPath -PathType Leaf)){return $null}
 return @{pid=$targetPid;procStartFt=$ft;pidDomain=(Property $row @('pidDomain'));pipe=$pipe;keyPath=$keyPath}
}
function Write-PipeLine([IntPtr]$handle,[string]$line){
 $data=[Text.Encoding]::UTF8.GetBytes($line+[char]10)
 [uint32]$written=0
 return [DreyPeerNative]::WriteFile($handle,$data,[uint32]$data.Length,[ref]$written,[IntPtr]::Zero) -and $written -eq $data.Length
}
if($request.action -eq 'prepare'){
 $live=Locate $request.configDirectory $request.sessionId $request.cwd $request.owner.pid
 if(!$live -or $live.procStartFt -ne [string]$request.owner.start){Fail 'peer_unverified' 'Drey 열린 세션 또는 peer 신원을 확인하지 못했어.'}
 Result @{ok=$true;sessionId=$request.sessionId;cwd=$request.cwd;pid=$live.pid;procStartFt=$live.procStartFt;pidDomain=$live.pidDomain;pipe=$live.pipe}
}
if($request.action -ne 'send'){Fail 'peer_worker_protocol' '알 수 없는 Drey peer 작업이야.' 'not_written'}
$live=Locate $request.configDirectory $request.sessionId $request.cwd $request.pid
if(!$live -or $live.procStartFt -ne [string]$request.procStartFt -or $live.pidDomain -ne [string]$request.pidDomain -or $live.pipe -ne [string]$request.pipe){
 Fail 'peer_identity_changed' 'Drey peer 신원이 전송 전에 바뀌었어.' 'not_written'
}
$handle=[DreyPeerNative]::CreateFileW($live.pipe,[uint32]3221225472,0,[IntPtr]::Zero,3,0,[IntPtr]::Zero)
if($handle -eq [IntPtr](-1)){Fail 'peer_pipe_unavailable' 'Drey 로컬 메시지 파이프를 열 수 없어.' 'not_written'}
$writingPayload=$false
try{
 [uint32]$serverPid=0
 if(![DreyPeerNative]::GetNamedPipeServerProcessId($handle,[ref]$serverPid) -or $serverPid -ne [uint32]$live.pid){
  Fail 'peer_pipe_owner_changed' 'Drey peer 파이프 소유자가 바뀌었어.' 'not_written'
 }
 $refreshed=Locate $request.configDirectory $request.sessionId $request.cwd $request.pid
 if(!$refreshed -or $refreshed.procStartFt -ne $live.procStartFt -or $refreshed.pidDomain -ne $live.pidDomain -or $refreshed.pipe -ne $live.pipe){
  Fail 'peer_identity_changed' 'Drey peer 상태가 전송 직전에 바뀌었어.' 'not_written'
 }
 $key=[IO.File]::ReadAllText($refreshed.keyPath,[Text.Encoding]::UTF8)|ConvertFrom-Json
 $token=Property $key @('peerToken')
 if($token -notmatch '^[0-9a-f]{32}$' -or (Property $key @('pidDomain')) -ne $live.pidDomain -or (Property $key @('procStartFt')) -ne $live.procStartFt){
  Fail 'peer_key_changed' 'Claude 로컬 피어 인증을 확인하지 못했어.' 'not_written'
 }
 if(!(Write-PipeLine $handle (@{type='auth';token=$token}|ConvertTo-Json -Compress))){
  Fail 'peer_auth_unavailable' 'Drey 피어에 인증 정보를 전달하지 못했어.' 'not_written'
 }
 $wire=@{msgV=1;msg_id=$request.messageId;type='user';priority='later';message=@{role='user';content=$request.message}}|ConvertTo-Json -Compress -Depth 5
 $writingPayload=$true
 if(!(Write-PipeLine $handle $wire)){Fail 'peer_write_unknown' 'Drey 입력 쓰기 결과를 확인하지 못했어.' 'unknown'}
 Result @{state='written'}
}catch{
 if($writingPayload){Fail 'peer_write_unknown' 'Drey 입력 쓰기 결과를 확인하지 못했어.' 'unknown'}
 Fail 'peer_before_write' 'Drey 요청을 쓰기 전에 파이프 확인이 중단됐어.' 'not_written'
}finally{[DreyPeerNative]::CloseHandle($handle)|Out-Null}
