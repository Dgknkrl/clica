$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '../..')
try {
    pnpm tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw 'TermHub build failed.' }
    $compiler = Join-Path $env:windir 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    $bundle = New-Item -ItemType Directory -Force 'target/release/bundle/windows-setup'
    $source = (Resolve-Path 'scripts/windows-setup/Setup.cs').Path
    $icon = (Resolve-Path 'src-tauri/icons/icon.ico').Path
    $payload = (Resolve-Path 'target/release/termhub.exe').Path
    $output = Join-Path $bundle.FullName 'TermHub_0.1.0_x64-setup.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 '/reference:System.Windows.Forms.dll,System.Drawing.dll,Microsoft.CSharp.dll' "/win32icon:$icon" "/resource:$payload,TermHub.Payload" "/out:$output" $source
    if ($LASTEXITCODE -ne 0) { throw 'Windows setup build failed.' }
    Get-Item -LiteralPath $output
}
finally {
    Pop-Location
}
