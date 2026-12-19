param(
    [string]$OutputPath = (Join-Path (Split-Path -Parent $PSScriptRoot) "assets\icon.ico")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$outDir = Split-Path -Parent $OutputPath
if (-not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

function New-IconPngBytes {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [float]($Size * 0.06)
    $w = [float]($Size - 2 * $pad)
    $radius = [float]($Size * 0.24)

    # Rounded square path
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $radius * 2
    $path.AddArc($pad, $pad, $d, $d, 180, 90)
    $path.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
    $path.AddArc($pad + $w - $d, $pad + $w - $d, $d, $d, 0, 90)
    $path.AddArc($pad, $pad + $w - $d, $d, $d, 90, 90)
    $path.CloseFigure()

    # Gradient background (Discord Blurple -> Deep Indigo)
    $rect = New-Object System.Drawing.RectangleF($pad, $pad, $w, $w)
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 88, 101, 242),
        [System.Drawing.Color]::FromArgb(255, 49, 55, 168),
        45.0
    )
    $g.FillPath($bgBrush, $path)

    # Subtle inner border highlight
    $borderWidth = [Math]::Max(1.0, $Size * 0.035)
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 255, 255, 255), $borderWidth)
    $g.DrawPath($borderPen, $path)

    # Crisp Play triangle (centered slightly right for optical balance)
    $p1 = New-Object System.Drawing.PointF([float]($Size * 0.36), [float]($Size * 0.26))
    $p2 = New-Object System.Drawing.PointF([float]($Size * 0.36), [float]($Size * 0.74))
    $p3 = New-Object System.Drawing.PointF([float]($Size * 0.75), [float]($Size * 0.50))

    # Drop shadow under play triangle
    $shadowOffset = [float]([Math]::Max(1.0, $Size * 0.03))
    $sp1 = New-Object System.Drawing.PointF([float]$p1.X, [float]($p1.Y + $shadowOffset))
    $sp2 = New-Object System.Drawing.PointF([float]$p2.X, [float]($p2.Y + $shadowOffset))
    $sp3 = New-Object System.Drawing.PointF([float]$p3.X, [float]($p3.Y + $shadowOffset))
    $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(75, 0, 0, 0))
    $g.FillPolygon($shadowBrush, [System.Drawing.PointF[]]@($sp1, $sp2, $sp3))

    $playBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.FillPolygon($playBrush, [System.Drawing.PointF[]]@($p1, $p2, $p3))

    # Small green live-status dot at bottom-right
    $dotSize = [float]($Size * 0.22)
    $dotX = [float]($Size * 0.71)
    $dotY = [float]($Size * 0.71)
    $ringBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 35, 39, 42))
    $ringPad = [float]([Math]::Max(1.0, $Size * 0.04))
    $g.FillEllipse($ringBrush, $dotX - $ringPad, $dotY - $ringPad, $dotSize + 2 * $ringPad, $dotSize + 2 * $ringPad)
    $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 59, 165, 92))
    $g.FillEllipse($dotBrush, $dotX, $dotY, $dotSize, $dotSize)

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()

    $ms.Dispose()
    $dotBrush.Dispose()
    $ringBrush.Dispose()
    $playBrush.Dispose()
    $shadowBrush.Dispose()
    $borderPen.Dispose()
    $bgBrush.Dispose()
    $path.Dispose()
    $g.Dispose()
    $bmp.Dispose()

    return $bytes
}

$sizes = @(16, 32, 48, 256)
$images = @()
foreach ($s in $sizes) {
    $images += ,@($s, (New-IconPngBytes -Size $s))
}

$fs = [System.IO.File]::Create($OutputPath)
$bw = New-Object System.IO.BinaryWriter($fs)

# ICONDIR header
$bw.Write([UInt16]0)             # Reserved
$bw.Write([UInt16]1)             # Type = 1 (ICO)
$bw.Write([UInt16]$images.Count) # Count

$offset = 6 + (16 * $images.Count)
foreach ($img in $images) {
    $s = [int]$img[0]
    $data = [byte[]]$img[1]
    $dim = if ($s -ge 256) { [byte]0 } else { [byte]$s }

    $bw.Write($dim)               # Width
    $bw.Write($dim)               # Height
    $bw.Write([byte]0)            # Color count
    $bw.Write([byte]0)            # Reserved
    $bw.Write([UInt16]1)          # Planes
    $bw.Write([UInt16]32)         # BitCount
    $bw.Write([UInt32]$data.Length) # BytesInRes
    $bw.Write([UInt32]$offset)    # ImageOffset

    $offset += $data.Length
}

foreach ($img in $images) {
    $data = [byte[]]$img[1]
    $bw.Write($data)
}

$bw.Flush()
$bw.Dispose()
$fs.Dispose()

Write-Output "Generated icon: $OutputPath"
