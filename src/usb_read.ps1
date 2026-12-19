# Lettura dati in tempo reale del regolatore AMPINVT (comando 0xB3) su COM3, 9600 8N1, con decodifica.
# Mappa dei campi: progetto ESPHome Ge0Lin/ampinvt_esphome (ampinvt.h). Uso: -Port COM3 -Count 1
param([string]$Port='COM3',[int]$Count=1)
$req=[byte[]](0x01,0xB3,0x01,0,0,0,0,0xB5)
$sp=New-Object System.IO.Ports.SerialPort $Port,9600,'None',8,'One'; $sp.ReadTimeout=1500; $sp.Open()
function U($r,$i,$n){ $v=0; for($k=0;$k -lt $n;$k++){ $v=$v*256+$r[$i+$k] }; $v }
function S16($r,$i){ $v=U $r $i 2; if($v -ge 0x8000){$v-0x10000}else{$v} }
for($c=0;$c -lt $Count;$c++){
  $sp.DiscardInBuffer(); $sp.Write($req,0,8); Start-Sleep -Milliseconds 800
  $n=$sp.BytesToRead; $r=New-Object byte[] $n; if($n){$sp.Read($r,0,$n)|Out-Null}
  $sum=0; for($k=0;$k -lt $n-1;$k++){$sum+=$r[$k]}
  if($n -ne 37 -or ($sum -band 0xFF) -ne $r[36] -or $r[1] -ne 0xB3){ "risposta non valida ($n byte): $(($r|%{$_.ToString('X2')}) -join ' ')"; continue }
  $st=$r[4]; $flags=@(); if($st -band 1){$flags+='in carica'}; if($st -band 2){$flags+='equalizzazione'}; if($st -band 4){$flags+='MPPT'}; if($st -band 8){$flags+='float'}; if($st -band 0x10){$flags+='limite corrente'}; if($st -band 0x80){$flags+='sovratensione PV'}
  [pscustomobject]@{
    Ora=(Get-Date -Format 'HH:mm:ss'); PV_V=(U $r 6 2)/10; Batt_V=(U $r 8 2)/100; Carica_A=(U $r 10 2)/100
    TempMPPT_C=(S16 $r 12)/10; TempBatt_C=(S16 $r 16)/10; Oggi_Wh=(U $r 20 4); Totale_kWh=(U $r 24 4)/1000
    Anomalie=('0x'+$r[3].ToString('X2')); Carica=($flags -join ', '); Rele=('0x'+$r[5].ToString('X2'))
  } | Format-List
  if($c -lt $Count-1){ Start-Sleep 5 } }
$sp.Close()
