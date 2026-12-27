[CmdletBinding()]
param(
    [ValidateSet("start", "stop", "restart", "status")]
    [string]$Action = "status",

    [string]$BindHost = "127.0.0.1",
    [int]$SenderPort = 8787,
    [int]$ReceiverPort = 8788,
    [int]$RelayPort = 8790,
    [int]$UnifiedPort = 8796,
    [string]$SenderTransport = "COM9",
    [string]$ReceiverTransport = "COM8",
    [int]$SyncIntervalMs = 15000,
    [string]$RelayName = "gateway-alpha",
    [string]$ShellName = "unified-client",
    [ValidateSet("windows", "background")]
    [string]$LaunchMode = "windows"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeRoot = Join-Path $PSScriptRoot "runtime"
$logDir = Join-Path $runtimeRoot "logs"
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source

function Get-RoleDefinitions {
    $cliPath = Join-Path $projectRoot "agent\src\cli.js"
    $senderStateDir = Join-Path $projectRoot "agent\state"
    $receiverStateDir = Join-Path $projectRoot "agent\state-receiver"
    $relayStateDir = Join-Path $projectRoot "agent\state-relay"
    $relayUrl = "http://$BindHost`:$RelayPort"
    $senderUrl = "http://$BindHost`:$SenderPort"
    $receiverUrl = "http://$BindHost`:$ReceiverPort"

    @(
        [PSCustomObject]@{
            Name = "sender"
            Port = $SenderPort
            Url = $senderUrl
            HealthUrl = "$senderUrl/health"
            ProbeUrl = "$senderUrl/health"
            OutLog = Join-Path $logDir "sender.out.log"
            ErrLog = Join-Path $logDir "sender.err.log"
            Command = @(
                $nodeExe,
                $cliPath,
                "serve",
                "--port", $SenderTransport,
                "--listen", "$SenderPort",
                "--state-dir", $senderStateDir,
                "--agent-name", "sender",
                "--remote-url", $relayUrl,
                "--target-agent", "receiver",
                "--sync-interval-ms", "$SyncIntervalMs"
            )
        }
        [PSCustomObject]@{
            Name = "receiver"
            Port = $ReceiverPort
            Url = $receiverUrl
            HealthUrl = "$receiverUrl/health"
            ProbeUrl = "$receiverUrl/health"
            OutLog = Join-Path $logDir "receiver.out.log"
            ErrLog = Join-Path $logDir "receiver.err.log"
            Command = @(
                $nodeExe,
                $cliPath,
                "serve",
                "--port", $ReceiverTransport,
                "--listen", "$ReceiverPort",
                "--state-dir", $receiverStateDir,
                "--agent-name", "receiver",
                "--remote-url", $relayUrl,
                "--target-agent", "sender",
                "--sync-interval-ms", "$SyncIntervalMs"
            )
        }
        [PSCustomObject]@{
            Name = "relay"
            Port = $RelayPort
            Url = $relayUrl
            HealthUrl = "$relayUrl/health"
            ProbeUrl = "$relayUrl/health"
            OutLog = Join-Path $logDir "relay.out.log"
            ErrLog = Join-Path $logDir "relay.err.log"
            Command = @(
                $nodeExe,
                $cliPath,
                "serve-relay",
                "--listen", "$RelayPort",
                "--state-dir", $relayStateDir,
                "--relay-name", $RelayName,
                "--route", "receiver=$receiverUrl",
                "--route", "sender=$senderUrl"
            )
        }
        [PSCustomObject]@{
            Name = "unified"
            Port = $UnifiedPort
            Url = "http://$BindHost`:$UnifiedPort"
            HealthUrl = "http://$BindHost`:$UnifiedPort/health"
            ProbeUrl = "http://$BindHost`:$UnifiedPort/ready"
            OutLog = Join-Path $logDir "unified.out.log"
            ErrLog = Join-Path $logDir "unified.err.log"
            Command = @(
                $nodeExe,
                $cliPath,
                "serve-unified",
                "--listen", "$UnifiedPort",
                "--sender-url", $senderUrl,
                "--receiver-url", $receiverUrl,
                "--relay-url", $relayUrl,
                "--shell-name", $ShellName
            )
        }
    )
}

function Test-Health {
    param([Parameter(Mandatory = $true)][string]$Url)

    try {
        $response = Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec 4
        return [PSCustomObject]@{
            Ok = [bool]$response.ok
            Payload = $response
            Error = $null
        }
    } catch {
        return [PSCustomObject]@{
            Ok = $false
            Payload = $null
            Error = $_.Exception.Message
        }
    }
}

function Get-PortListenerPid {
    param([Parameter(Mandatory = $true)][int]$Port)

    try {
        $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop |
            Select-Object -First 1
        if ($null -ne $listener) {
            return [int]$listener.OwningProcess
        }
    } catch {
        return $null
    }

    return $null
}

function Get-StackStatus {
    param(
        [Parameter(Mandatory = $true)]$Definitions,
        [Parameter(Mandatory = $true)][hashtable]$Metadata
    )

    $rows = foreach ($definition in $Definitions) {
        $probeUrl = if ($definition.PSObject.Properties.Name -contains "ProbeUrl" -and $definition.ProbeUrl) {
            $definition.ProbeUrl
        } else {
            $definition.HealthUrl
        }
        $health = Test-Health -Url $probeUrl
        $portPid = Get-PortListenerPid -Port $definition.Port
        $meta = if ($Metadata.ContainsKey($definition.Name)) { $Metadata[$definition.Name] } else { $null }
        [PSCustomObject]@{
            Role = $definition.Name
            Port = $definition.Port
            PID = if ($portPid) { $portPid } elseif ($meta) { $meta.Pid } else { $null }
            Health = if ($health.Ok) { "ok" } else { "down" }
            Url = $definition.Url
            OutLog = $definition.OutLog
        }
    }

    $rows | Format-Table -AutoSize
}

$definitions = Get-RoleDefinitions
if ($BindHost -ne "127.0.0.1") { throw "Only local IPv4 loopback is supported." }
if ($Action -eq "status") {
    Get-StackStatus -Definitions $definitions -Metadata @{}
    return
}
if ($Action -ne "start") {
    throw "Use Ctrl+C in the owning session to stop it. Start again for a fresh stack."
}
# Only public launch options cross argv. Never pass credentials through PowerShell.
$plan = ConvertTo-Json -InputObject $definitions -Depth 5 -Compress
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($plan))
Push-Location $projectRoot
try {
    & $nodeExe (Join-Path $projectRoot "agent\scripts\stack.js") $encoded $LaunchMode
    if ($LASTEXITCODE -ne 0) { throw "Stack stopped unexpectedly." }
} finally {
    Pop-Location
}
