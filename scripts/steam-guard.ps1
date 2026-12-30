param([string]$AccountLabel, [ValidateSet('email', 'mobile')][string]$Kind)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object System.Windows.Forms.Form
    $form.Text = "SteamFarm - Steam Guard - $AccountLabel"
    $form.ClientSize = New-Object System.Drawing.Size(440, 175)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $label = New-Object System.Windows.Forms.Label
    $label.Location = New-Object System.Drawing.Point(16, 16)
    $label.Size = New-Object System.Drawing.Size(408, 45)
    $label.Text = "Enter the Steam Guard $Kind code for $AccountLabel.`r`nThis window closes after you submit the code."
    $inputBox = New-Object System.Windows.Forms.TextBox
    $inputBox.Location = New-Object System.Drawing.Point(16, 68)
    $inputBox.Size = New-Object System.Drawing.Size(408, 28)
    $inputBox.UseSystemPasswordChar = $true
    $inputBox.MaxLength = 10
    $submit = New-Object System.Windows.Forms.Button
    $submit.Text = 'Continue'
    $submit.Location = New-Object System.Drawing.Point(224, 120)
    $submit.Size = New-Object System.Drawing.Size(95, 30)
    $submit.Add_Click({
        if ($inputBox.Text.Trim() -match '^[A-Za-z0-9]{5,10}$') {
            $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
            $form.Close()
        } else {
            $label.Text = 'Enter the letters and numbers from your Steam Guard code.'
            [void]$inputBox.Focus()
        }
    })
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = 'Cancel'
    $cancel.Location = New-Object System.Drawing.Point(329, 120)
    $cancel.Size = New-Object System.Drawing.Size(95, 30)
    $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.Controls.AddRange(@($label, $inputBox, $submit, $cancel))
    $form.AcceptButton = $submit
    $form.CancelButton = $cancel
    $form.Add_Shown({ $form.Activate(); [void]$inputBox.Focus() })
    $result = $form.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::Out.Write($inputBox.Text.Trim().ToUpperInvariant())
        $inputBox.Clear()
        $form.Dispose()
        exit 0
    }
    $form.Dispose()
    exit 2
} catch {
    [Console]::Error.Write('Steam Guard window could not open.')
    exit 1
}
