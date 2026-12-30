param([ValidateSet('protect', 'unprotect')][string]$Operation)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.Security
    $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
    $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($Operation -eq 'protect') {
        $resultBytes = [System.Security.Cryptography.ProtectedData]::Protect($inputBytes, $null, $scope)
    } else {
        $resultBytes = [System.Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $null, $scope)
    }
    [Console]::Out.Write([Convert]::ToBase64String($resultBytes))
} catch {
    [Console]::Error.Write('Windows session protection failed. Run configuration again under the same Windows account.')
    exit 1
}
