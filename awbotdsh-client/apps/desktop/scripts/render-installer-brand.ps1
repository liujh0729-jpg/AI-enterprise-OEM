<#
.SYNOPSIS
    Render the installer brand artwork (AW mark above, product caption below).
.DESCRIPTION
    Deterministic GDI+ renderer that writes the four PNGs consumed by
    prepare-windows-installer.ps1, which composites them onto the light or dark
    installer background. Artwork is transparent so each theme keeps its own
    background; the light pair is black-on-transparent as the brand asks for,
    and the dark pair is the inverted artwork so it stays legible on the dark
    installer surface.
.PARAMETER OutputDirectory
    Directory for the PNGs. Defaults to ../installer/assets.
.EXAMPLE
    pwsh -NoProfile -File scripts/render-installer-brand.ps1
#>
[CmdletBinding()]
param(
    [string] $OutputDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$assetsRoot = if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    Join-Path $PSScriptRoot '../installer/assets'
} else {
    $OutputDirectory
}
New-Item -ItemType Directory -Force -Path $assetsRoot | Out-Null

# The installer lays the brand out in a 600x196 logical band (theme.nsh).
$canvasWidth = 600
$canvasHeight = 196
$markSize = 112
$markRadius = 26
$markTop = 12
$gapBelowMark = 16
$captionBottomBand = 26

Add-Type -AssemblyName System.Drawing

function New-BrandBitmap {
    param([int] $scale)
    $bitmap = [Drawing.Bitmap]::new($canvasWidth * $scale, $canvasHeight * $scale, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
        # Grayscale AA: ClearType's subpixel edges bake orange/blue fringes into a
        # transparent PNG, and the installer composites this art onto either theme.
        $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.ScaleTransform($scale, $scale)
        return @{ Bitmap = $bitmap; Graphics = $graphics }
    } catch {
        $graphics.Dispose()
        $bitmap.Dispose()
        throw
    }
}

function Set-RoundedPath {
    param([Drawing.Drawing2D.GraphicsPath] $path, [single] $x, [single] $y, [single] $size, [single] $radius)
    $d = $radius * 2
    $path.AddArc($x, $y, $d, $d, 180, 90) | Out-Null
    $path.AddArc($x + $size - $d, $y, $d, $d, 270, 90) | Out-Null
    $path.AddArc($x + $size - $d, $y + $size - $d, $d, $d, 0, 90) | Out-Null
    $path.AddArc($x, $y + $size - $d, $d, $d, 90, 90) | Out-Null
    $path.CloseFigure() | Out-Null
}

function Write-BrandArt {
    param(
        [string] $path,
        [int] $scale,
        # Tile and glyph swap roles between themes so the mark keeps its shape.
        [Drawing.Color] $markFill,
        [Drawing.Color] $markGlyph,
        [Drawing.Color] $caption
    )
    $surface = New-BrandBitmap -scale $scale
    try {
        $graphics = $surface.Graphics
        $left = ($canvasWidth - $markSize) / 2

        $tile = [Drawing.Drawing2D.GraphicsPath]::new()
        try {
            Set-RoundedPath -path $tile -x $left -y $markTop -size $markSize -radius $markRadius
            $fill = [Drawing.SolidBrush]::new($markFill)
            try { $graphics.FillPath($fill, $tile) } finally { $fill.Dispose() }
        } finally { $tile.Dispose() }

        # "AW" fills the tile the way the application icon does.
        $format = [Drawing.StringFormat]::new()
        $format.Alignment = [Drawing.StringAlignment]::Center
        $format.LineAlignment = [Drawing.StringAlignment]::Center
        try {
            $awFont = [Drawing.Font]::new('Segoe UI', 54, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Pixel)
            try {
                $tileBox = [Drawing.RectangleF]::new([single] $left, [single] $markTop, [single] $markSize, [single] $markSize)
                $glyph = [Drawing.SolidBrush]::new($markGlyph)
                try { $graphics.DrawString('AW', $awFont, $glyph, $tileBox, $format) } finally { $glyph.Dispose() }
            } finally { $awFont.Dispose() }

            $captionTop = $markTop + $markSize + $gapBelowMark
            $captionBox = [Drawing.RectangleF]::new(0, [single] $captionTop, [single] $canvasWidth, [single] $captionBottomBand)
            $captionFont = [Drawing.Font]::new('Microsoft YaHei UI', 14, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
            try {
                $ink = [Drawing.SolidBrush]::new($caption)
                try { $graphics.DrawString('AWBotDSH 基于 DeepSeek Harness 深度开发', $captionFont, $ink, $captionBox, $format) } finally { $ink.Dispose() }
            } finally { $captionFont.Dispose() }
        } finally { $format.Dispose() }

        $bitmap = $surface.Bitmap
        $bitmap.Save($path, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $surface.Graphics.Dispose()
        $surface.Bitmap.Dispose()
    }
}

$black = [Drawing.Color]::FromArgb(255, 17, 17, 19)
$white = [Drawing.Color]::FromArgb(255, 255, 255, 255)

foreach ($variant in @(
        @{ name = 'brand'; scale = 1; markFill = $black; markGlyph = $white; caption = $black },
        @{ name = 'brand-2x'; scale = 2; markFill = $black; markGlyph = $white; caption = $black },
        # The dark installer paints on a near-black surface: invert the mark and the caption.
        @{ name = 'brand-dark'; scale = 1; markFill = $white; markGlyph = $black; caption = $white },
        @{ name = 'brand-dark-2x'; scale = 2; markFill = $white; markGlyph = $black; caption = $white }
    )) {
    $target = Join-Path $assetsRoot "$($variant.name).png"
    Write-BrandArt -path $target -scale $variant.scale -markFill $variant.markFill -markGlyph $variant.markGlyph -caption $variant.caption
    Write-Output "rendered $target ($($canvasWidth * $variant.scale)x$($canvasHeight * $variant.scale))"
}
