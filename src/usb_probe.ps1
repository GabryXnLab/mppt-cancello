function Add8($a,$c){ $p=[byte[]]@($a,$c,1,0,0,0,0); $s=0; $p|%{$s+=$_}; ,($p+[byte]($s -band 0xFF)) }
function Crc($p){ $crc=0xFFFF; foreach($x in $p){ $crc=$crc -bxor $x; for($i=0;$i -lt 8;$i++){ if($crc -band 1){$crc=($crc -shr 1) -bxor 0xA001}else{$crc=$crc -shr 1} } }; ,($p+[byte]($crc -band 0xFF)+[byte]($crc -shr 8)) }
function Hex($b){ ($b | % { $_.ToString('X2') }) -join ' ' }
$tot=0
foreach ($baud in 9600,1200) {
  $sp = New-Object System.IO.Ports.SerialPort 'COM3',$baud,'None',8,'One'; $sp.Open()
  $frames = @()
  foreach($a in 0,1,2,0xFF){ foreach($c in 0xB3,0xA3){ $frames += ,(Add8 $a $c) } }
  foreach($a in 1,0xFF){ foreach($fc in 3,4){ $frames += ,(Crc ([byte[]]@($a,$fc,0,0,0,10))) } }
  foreach($f in $frames){ $sp.DiscardInBuffer(); $sp.Write($f,0,$f.Length); Start-Sleep -Milliseconds 800
    $n=$sp.BytesToRead; $tot+=$n; if($n){ $b=New-Object byte[] $n; $sp.Read($b,0,$n)|Out-Null; "[$baud] $(Hex $f) -> $(Hex $b)" } }
  Start-Sleep 5; $n=$sp.BytesToRead; $tot+=$n; "[$baud] ascolto 5 s: $n byte"
  $sp.Close() }
"TOTALE byte ricevuti: $tot"
