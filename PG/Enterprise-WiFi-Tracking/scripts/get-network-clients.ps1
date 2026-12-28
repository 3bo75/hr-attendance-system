param([string]$InterfaceAlias = '')

$ErrorActionPreference = 'Stop'
try {
    if ($InterfaceAlias) {
        $configuration = Get-NetIPConfiguration -InterfaceAlias $InterfaceAlias -ErrorAction Stop
    } else {
        $configurations = @(Get-NetIPConfiguration -ErrorAction Stop | Where-Object {
            $_.NetAdapter.Status -eq 'Up' -and
            $_.IPv4Address -and
            $_.IPv4DefaultGateway -and
            @($_.IPv4Address | Where-Object {
                $_.IPAddress -notlike '127.*' -and
                $_.IPAddress -notlike '169.254.*'
            }).Count -gt 0
        })

        $configuration = $configurations | Sort-Object @{
            Expression = {
                $score = 1
                if ($_.NetAdapter.InterfaceDescription -match 'Wi-Fi|Wireless|802\.11') { $score = 0 }
                if ($_.NetAdapter.InterfaceDescription -match 'Virtual|Hyper-V|VMware|TAP|VPN|Loopback') { $score += 2 }
                $score
            }
        }, InterfaceIndex | Select-Object -First 1
    }

    if ($null -eq $configuration) {
        throw 'No active IPv4 network with a default gateway was found. Connect the laptop to Wi-Fi or Ethernet and try again.'
    }

    function ConvertTo-UInt32Address([string]$Address) {
        $bytes = ([System.Net.IPAddress]::Parse($Address)).GetAddressBytes()
        [Array]::Reverse($bytes)
        return [BitConverter]::ToUInt32($bytes, 0)
    }

    function ConvertFrom-UInt32Address([uint32]$Value) {
        $bytes = [BitConverter]::GetBytes($Value)
        [Array]::Reverse($bytes)
        return [System.Net.IPAddress]::new($bytes).ToString()
    }

    function Get-SegmentScan($configuration, [bool]$IsExtra) {
        $ipEntry = @($configuration.IPv4Address | Where-Object {
            $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*'
        } | Select-Object -First 1)[0]
        if ($null -eq $ipEntry) { throw 'The selected network adapter has no usable IPv4 address.' }

        $localIp = [string]$ipEntry.IPAddress
        $prefixLength = [int]$ipEntry.PrefixLength
        $gatewayEntry = @($configuration.IPv4DefaultGateway | Select-Object -First 1)[0]
        $gateway = if ($null -ne $gatewayEntry) { [string]$gatewayEntry.NextHop } else { $null }

        $ipValue = ConvertTo-UInt32Address $localIp
        $mask = [uint64]0
        for ($i = 0; $i -lt $prefixLength; $i++) {
            $mask = ($mask -shl 1) -bor 1
        }
        if ($prefixLength -eq 0) { $mask = [uint64]0 }
        else { $mask = $mask -shl (32 - $prefixLength) }

        $networkValue = [uint32]($ipValue -band $mask)
        $networkAddress = ConvertFrom-UInt32Address $networkValue
        $cidr = "$networkAddress/$prefixLength"
        $addressCount = [math]::Pow(2, 32 - $prefixLength)
        $broadcastAddress = ConvertFrom-UInt32Address ([uint32]($networkValue + $addressCount - 1))
        $scanMode = 'arp_cache'
        $scannedHostCount = 0

        if ($prefixLength -ge 22 -and $prefixLength -le 30) {
            $scanMode = 'subnet_sweep'
            $targets = New-Object System.Collections.Generic.List[string]
            for ($offset = 1; $offset -lt ($addressCount - 1); $offset++) {
                $targets.Add((ConvertFrom-UInt32Address ([uint32]($networkValue + $offset))))
            }
            $scannedHostCount = $targets.Count
            $pings = @()
            foreach ($target in $targets) {
                $ping = New-Object System.Net.NetworkInformation.Ping
                $task = $ping.SendPingAsync($target, 350)
                $pings += [pscustomobject]@{ Ip = $target; Task = $task; Ping = $ping }
            }
            $tasks = [System.Threading.Tasks.Task[]]@($pings | ForEach-Object { $_.Task })
            if ($tasks.Count -gt 0) {
                try { [System.Threading.Tasks.Task]::WaitAll($tasks, 5000) | Out-Null } catch { }
            }
            foreach ($item in $pings) {
                $item.Ping.Dispose()
            }
            Start-Sleep -Milliseconds 100
        }

        $clients = New-Object System.Collections.Generic.List[object]
        $neighbors = @(Get-NetNeighbor -InterfaceIndex $configuration.InterfaceIndex -AddressFamily IPv4 -ErrorAction Stop)
        foreach ($neighbor in $neighbors) {
            $ip = [string]$neighbor.IPAddress
            if ($ip -notmatch '^\d{1,3}(?:\.\d{1,3}){3}$') { continue }
            $neighborValue = ConvertTo-UInt32Address $ip
            if (($neighborValue -band $mask) -ne $networkValue) { continue }
            $state = [string]$neighbor.State
            if ($state -in @('Incomplete', 'Unknown')) { continue }
            if ($ip -eq $networkAddress -or $ip -eq $broadcastAddress) { continue }

            $mac = [string]$neighbor.LinkLayerAddress
            if ($mac -notmatch '^[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}$') { continue }
            if ($mac -eq '00-00-00-00-00-00' -or $mac -match '^(FF-FF-FF|01-00-5E|33-33)') { continue }
            $clients.Add([pscustomobject]@{
                mac = $mac
                ip = $ip
                state = $state
            })
        }


        return [pscustomobject]@{
            scanMode = $scanMode
            scannedHostCount = $scannedHostCount
            network = [pscustomobject]@{
                interfaceIndex = [int]$configuration.InterfaceIndex
                interfaceName = [string]$configuration.InterfaceAlias
                localIp = $localIp
                prefixLength = $prefixLength
                cidr = $cidr
                gateway = $gateway
                networkKey = "$cidr|$gateway"
            }
            clients = $clients.ToArray()
        }
    }

    $primary = Get-SegmentScan $configuration $false

    # A hotspot hosted by this laptop (Windows Mobile Hotspot) lives on its own adapter that has no default gateway,
    # so it is never the primary network. Scan it too so phones joined to the laptop's hotspot are recognised.
    $extras = @()
    if (-not $InterfaceAlias) {
        $hotspotConfigs = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object {
            $_.NetAdapter.Status -eq 'Up' -and
            $_.InterfaceIndex -ne $configuration.InterfaceIndex -and
            -not $_.IPv4DefaultGateway -and
            @($_.IPv4Address | Where-Object { $_.IPAddress -like '192.168.137.*' }).Count -gt 0
        })
        foreach ($hotspotConfig in $hotspotConfigs) {
            try { $extras += Get-SegmentScan $hotspotConfig $true } catch { }
        }
    }

    [pscustomobject]@{
        success = $true
        scanMode = $primary.scanMode
        scannedHostCount = $primary.scannedHostCount
        network = $primary.network
        clients = $primary.clients
        extraNetworks = @($extras)
    } | ConvertTo-Json -Depth 8 -Compress
}
catch {
    [pscustomobject]@{
        success = $false
        error = $_.Exception.Message
        clients = @()
    } | ConvertTo-Json -Depth 4 -Compress
    exit 1
}
