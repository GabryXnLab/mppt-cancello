param([int]$baud=9600,[int]$sec=60)
$sp = New-Object System.IO.Ports.SerialPort 'COM3',$baud,'None',8,'One'
$script:err=0; Register-ObjectEvent $sp ErrorReceived -Action { $script:err++ } | Out-Null
$sp.Open(); $buf=New-Object System.Collections.Generic.List[byte]
$t=[Diagnostics.Stopwatch]::StartNew()
while($t.Elapsed.TotalSeconds -lt $sec){ $n=$sp.BytesToRead; if($n){ $b=New-Object byte[] $n; $sp.Read($b,0,$n)|Out-Null; $buf.AddRange($b); "{0,5:N1}s +{1} byte" -f $t.Elapsed.TotalSeconds,$n }; Start-Sleep -Milliseconds 50 }
$sp.Close()
"[$baud] solo ascolto $sec s: $($buf.Count) byte, errori seriali: $script:err"
if($buf.Count){ ($buf | select -First 200 | % { $_.ToString('X2') }) -join ' ' }
