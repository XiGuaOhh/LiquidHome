<?php
declare(strict_types=1);

/**
 * 媒体处理模块（照片墙缩放、头像/背景/封面上传、自动清理孤儿旧图）
 */

function lh_resize_image(string $source, string $targetBase, int $maxSide): ?string
{
    if (!function_exists('imagecreatetruecolor')) {
        return null;
    }
    $info = @getimagesize($source);
    if (!$info || !lh_can_decode_bitmap((int) $info[0], (int) $info[1])) {
        return null;
    }
    $readers = [
        'image/jpeg' => 'imagecreatefromjpeg',
        'image/png'  => 'imagecreatefrompng',
        'image/gif'  => 'imagecreatefromgif',
        'image/webp' => 'imagecreatefromwebp',
    ];
    $reader = $readers[$info['mime'] ?? ''] ?? '';
    if ($reader === '' || !function_exists($reader)) {
        return null;
    }
    $image = @$reader($source);
    if (!$image) {
        return null;
    }

    try {
        if (($info['mime'] ?? '') === 'image/jpeg' && function_exists('exif_read_data')) {
            $exif = @exif_read_data($source);
            $orientation = (int) ($exif['Orientation'] ?? 1);
            if (in_array($orientation, [2, 4, 5, 7], true)) {
                imageflip($image, IMG_FLIP_HORIZONTAL);
            }
            $rotation = [3 => 180, 4 => 180, 5 => -90, 6 => -90, 7 => 90, 8 => 90][$orientation] ?? 0;
            if ($rotation !== 0) {
                $rotated = imagerotate($image, $rotation, 0);
                if ($rotated) {
                    imagedestroy($image);
                    $image = $rotated;
                }
            }
        }
        $width = imagesx($image);
        $height = imagesy($image);
        $ratio = min(1, $maxSide / max($width, $height));
        $dstW = max(1, (int) round($width * $ratio));
        $dstH = max(1, (int) round($height * $ratio));
        $target = imagecreatetruecolor($dstW, $dstH);
        if (!$target) {
            return null;
        }
        try {
            imagealphablending($target, false);
            imagesavealpha($target, true);
            $transparent = imagecolorallocatealpha($target, 0, 0, 0, 127);
            imagefill($target, 0, 0, $transparent);
            imagecopyresampled($target, $image, 0, 0, 0, 0, $dstW, $dstH, $width, $height);
            $outPath = $targetBase . (function_exists('imagewebp') ? '.webp' : '.png');
            $ok = function_exists('imagewebp') ? @imagewebp($target, $outPath, 82) : @imagepng($target, $outPath, 6);
            if (!$ok || !is_file($outPath) || filesize($outPath) < 1) {
                return null;
            }
            return $outPath;
        } finally {
            imagedestroy($target);
        }
    } finally {
        imagedestroy($image);
    }
}

/**
 * 安全删除属于指定 uploads 子目录的旧图片，防止堆积孤儿文件
 */
function lh_delete_local_upload(string $relPath, string $subDir): void
{
    $relPath = str_replace('\\', '/', trim($relPath));
    $prefix = 'uploads/' . trim($subDir, '/') . '/';
    if ($relPath === '' || strpos($relPath, $prefix) !== 0 || strpos($relPath, '..') !== false) {
        return;
    }
    $fullPath = LH_PUBLIC_DIR . '/' . $relPath;
    $realDir = @realpath(LH_UPLOADS_DIR . '/' . trim($subDir, '/'));
    $realFile = @realpath($fullPath);
    if ($realDir && $realFile && strpos($realFile, $realDir . DIRECTORY_SEPARATOR) === 0 && is_file($realFile)) {
        @unlink($realFile);
    }
}

/**
 * 同步帖子封面可见性：草稿帖子的本地封面移入私有目录隔离，公开发布时移回公开目录；彻底未引用的封面直接删除
 */
/**
 * 二进制兜底剥离 JPEG/PNG/WebP 中的 EXIF、GPS、XMP、文本注释等敏感元数据块
 */
function lh_binary_strip_metadata(string $path, string $mime): bool
{
    $raw = @file_get_contents($path);
    if ($raw === false || $raw === '') {
        return false;
    }
    $clean = null;

    if ($mime === 'image/jpeg') {
        $len = strlen($raw);
        if ($len < 4 || substr($raw, 0, 2) !== "\xFF\xD8") {
            return false;
        }
        $out = "\xFF\xD8";
        $pos = 2;
        while ($pos < $len) {
            if ($raw[$pos] !== "\xFF") {
                return false;
            }
            while ($pos < $len && $raw[$pos] === "\xFF") {
                $pos++;
            }
            if ($pos >= $len) {
                break;
            }
            $marker = ord($raw[$pos]);
            $pos++;
            if ($marker === 0xD9) {
                $out .= "\xFF\xD9";
                break;
            }
            if ($marker === 0xDA) {
                $out .= "\xFF\xDA" . substr($raw, $pos);
                $clean = $out;
                break;
            }
            if (($marker >= 0xD0 && $marker <= 0xD8) || $marker === 0x01) {
                $out .= "\xFF" . chr($marker);
                continue;
            }
            if ($pos + 2 > $len) {
                return false;
            }
            $segLen = unpack('n', substr($raw, $pos, 2))[1];
            if ($segLen < 2 || $pos + $segLen > $len) {
                return false;
            }
            // 剥离 APP1..APP15 (0xE1..0xEF，含 EXIF/GPS/XMP/IPTC) 与 COM (0xFE)
            if (!(($marker >= 0xE1 && $marker <= 0xEF) || $marker === 0xFE)) {
                $out .= "\xFF" . chr($marker) . substr($raw, $pos, $segLen);
            }
            $pos += $segLen;
        }
    } elseif ($mime === 'image/png') {
        $sig = "\x89PNG\r\n\x1a\n";
        $len = strlen($raw);
        if ($len < 8 || substr($raw, 0, 8) !== $sig) {
            return false;
        }
        $out = $sig;
        $pos = 8;
        $dropTypes = ['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'];
        while ($pos + 12 <= $len) {
            $chunkLen = unpack('N', substr($raw, $pos, 4))[1];
            $type = substr($raw, $pos + 4, 4);
            $totalChunk = 12 + $chunkLen;
            if ($chunkLen < 0 || $pos + $totalChunk > $len) {
                return false;
            }
            if (!in_array($type, $dropTypes, true)) {
                $out .= substr($raw, $pos, $totalChunk);
            }
            $pos += $totalChunk;
            if ($type === 'IEND') {
                $clean = $out;
                break;
            }
        }
    } elseif ($mime === 'image/webp') {
        $len = strlen($raw);
        if ($len < 12 || substr($raw, 0, 4) !== 'RIFF' || substr($raw, 8, 4) !== 'WEBP') {
            return false;
        }
        $body = '';
        $pos = 12;
        while ($pos + 8 <= $len) {
            $fourcc = substr($raw, $pos, 4);
            $cLen = unpack('V', substr($raw, $pos + 4, 4))[1];
            $padded = $cLen + ($cLen % 2);
            if ($pos + 8 + $padded > $len) {
                break;
            }
            if ($fourcc === 'EXIF' || $fourcc === 'XMP ') {
                $pos += 8 + $padded;
                continue;
            }
            $chunkData = substr($raw, $pos + 8, $padded);
            if ($fourcc === 'VP8X' && $cLen >= 10) {
                $flags = ord($chunkData[0]) & ~(0x08 | 0x04);
                $chunkData[0] = chr($flags);
            }
            $body .= $fourcc . pack('V', $cLen) . $chunkData;
            $pos += 8 + $padded;
        }
        if ($body !== '') {
            $clean = 'RIFF' . pack('V', 4 + strlen($body)) . 'WEBP' . $body;
        }
    } elseif ($mime === 'image/gif') {
        $len = strlen($raw);
        if ($len < 14 || (substr($raw, 0, 6) !== 'GIF87a' && substr($raw, 0, 6) !== 'GIF89a')) {
            return false;
        }
        $packed = ord($raw[10]);
        $pos = 13;
        if (($packed & 0x80) !== 0) {
            $gctSize = 3 * (1 << (($packed & 0x07) + 1));
            $pos += $gctSize;
        }
        if ($pos > $len) {
            return false;
        }
        $out = substr($raw, 0, $pos);
        $skipSubBlocks = static function (string $buf, int &$idx, int $max): bool {
            while ($idx < $max) {
                $sbLen = ord($buf[$idx]);
                $idx++;
                if ($sbLen === 0) {
                    return true;
                }
                if ($idx + $sbLen > $max) {
                    return false;
                }
                $idx += $sbLen;
            }
            return false;
        };
        while ($pos < $len) {
            $intro = ord($raw[$pos]);
            if ($intro === 0x3B) {
                $out .= "\x3B";
                $clean = $out;
                break;
            }
            if ($intro === 0x2C) {
                if ($pos + 10 > $len) {
                    return false;
                }
                $start = $pos;
                $imgPacked = ord($raw[$pos + 9]);
                $pos += 10;
                if (($imgPacked & 0x80) !== 0) {
                    $lctSize = 3 * (1 << (($imgPacked & 0x07) + 1));
                    $pos += $lctSize;
                }
                if ($pos >= $len) {
                    return false;
                }
                $pos++; // LZW minimum code size
                if (!$skipSubBlocks($raw, $pos, $len)) {
                    return false;
                }
                $out .= substr($raw, $start, $pos - $start);
                continue;
            }
            if ($intro === 0x21) {
                if ($pos + 2 > $len) {
                    return false;
                }
                $start = $pos;
                $label = ord($raw[$pos + 1]);
                $pos += 2;
                $isComment = ($label === 0xFE);
                $isXmp = false;
                if ($label === 0xFF && $pos < $len) {
                    $appBlkLen = ord($raw[$pos]);
                    if ($pos + 1 + $appBlkLen <= $len) {
                        $appId = substr($raw, $pos + 1, $appBlkLen);
                        if (stripos($appId, 'XMP') !== false) {
                            $isXmp = true;
                        }
                    }
                }
                if (!$skipSubBlocks($raw, $pos, $len)) {
                    return false;
                }
                if (!$isComment && !$isXmp) {
                    $out .= substr($raw, $start, $pos - $start);
                }
                continue;
            }
            return false;
        }
    }

    if ($clean === null || $clean === '') {
        return false;
    }
    $tmp = $path . '.bin.tmp';
    if (@file_put_contents($tmp, $clean, LOCK_EX) !== false && filesize($tmp) > 0) {
        if (@rename($tmp, $path)) {
            @chmod($path, 0644);
            return true;
        }
    }
    if (is_file($tmp)) {
        @unlink($tmp);
    }
    return false;
}

/**
 * 估算当前 PHP 剩余内存是否足以安全解码指定分辨率的位图（防止高宽压缩炸弹触发 OOM）
 */
function lh_can_decode_bitmap(int $width, int $height): bool
{
    if ($width <= 0 || $height <= 0 || ($width * $height) > 16000000) {
        return false;
    }
    $rawLimit = trim((string) ini_get('memory_limit'));
    if ($rawLimit === '' || $rawLimit === '-1') {
        return true;
    }
    $unit = strtolower(substr($rawLimit, -1));
    $bytes = (int) $rawLimit;
    if ($unit === 'g') {
        $bytes *= 1024 * 1024 * 1024;
    } elseif ($unit === 'm') {
        $bytes *= 1024 * 1024;
    } elseif ($unit === 'k') {
        $bytes *= 1024;
    }
    if ($bytes <= 0) {
        return true;
    }
    // 源图 + 目标缩略画布 + GD 开销保守按每像素 8 字节 + 24MB 安全余量估算
    $needed = ($width * $height * 8) + (24 * 1024 * 1024);
    return ($bytes - memory_get_usage(true)) > $needed;
}

/**
 * 去除图片中的 EXIF/GPS/注释等敏感元数据（<=16MP 且内存充足时用 GD 重绘；超大图、GIF 或无 GD 时用低内存二进制剥离）
 */
function lh_reencode_strip_exif(string $path, string $mime, int $maxEdge = 4096): void
{
    if ($mime === 'image/gif') {
        if (!lh_binary_strip_metadata($path, 'image/gif')) {
            @unlink($path);
            throw new RuntimeException('无法安全清理 GIF 图片元数据，已拒绝保存。');
        }
        return;
    }
    $reencoded = false;
    $info = @getimagesize($path);
    $readers = [
        'image/jpeg' => 'imagecreatefromjpeg',
        'image/png'  => 'imagecreatefrompng',
        'image/webp' => 'imagecreatefromwebp',
    ];
    $reader = $readers[$mime] ?? '';

    if ($info && lh_can_decode_bitmap((int) $info[0], (int) $info[1]) && function_exists('imagecreatetruecolor') && $reader !== '' && function_exists($reader)) {
        $src = @$reader($path);
        if ($src) {
            try {
                if ($mime === 'image/jpeg' && function_exists('exif_read_data')) {
                    $exif = @exif_read_data($path);
                    $orientation = (int) ($exif['Orientation'] ?? 1);
                    if (in_array($orientation, [2, 4, 5, 7], true)) {
                        imageflip($src, IMG_FLIP_HORIZONTAL);
                    }
                    $rotation = [3 => 180, 4 => 180, 5 => -90, 6 => -90, 7 => 90, 8 => 90][$orientation] ?? 0;
                    if ($rotation !== 0) {
                        $rotated = imagerotate($src, $rotation, 0);
                        if ($rotated) {
                            imagedestroy($src);
                            $src = $rotated;
                        }
                    }
                }
                $srcW = imagesx($src);
                $srcH = imagesy($src);
                $dstW = $srcW;
                $dstH = $srcH;
                if ($maxEdge > 0 && ($srcW > $maxEdge || $srcH > $maxEdge)) {
                    $ratio = min($maxEdge / $srcW, $maxEdge / $srcH);
                    $dstW = max(1, (int) round($srcW * $ratio));
                    $dstH = max(1, (int) round($srcH * $ratio));
                }
                $dst = imagecreatetruecolor($dstW, $dstH);
                if ($dst) {
                    try {
                        imagealphablending($dst, false);
                        imagesavealpha($dst, true);
                        $transparent = imagecolorallocatealpha($dst, 0, 0, 0, 127);
                        imagefill($dst, 0, 0, $transparent);
                        if ($dstW === $srcW && $dstH === $srcH) {
                            imagecopy($dst, $src, 0, 0, 0, 0, $srcW, $srcH);
                        } else {
                            imagecopyresampled($dst, $src, 0, 0, 0, 0, $dstW, $dstH, $srcW, $srcH);
                        }
                        $tmp = $path . '.clean.tmp';
                        $ok = false;
                        if ($mime === 'image/jpeg') {
                            $ok = @imagejpeg($dst, $tmp, 90);
                        } elseif ($mime === 'image/png') {
                            $ok = @imagepng($dst, $tmp, 6);
                        } elseif ($mime === 'image/webp' && function_exists('imagewebp')) {
                            $ok = @imagewebp($dst, $tmp, 88);
                        }
                        if ($ok && is_file($tmp) && filesize($tmp) > 0 && @rename($tmp, $path)) {
                            @chmod($path, 0644);
                            $reencoded = true;
                        } elseif (is_file($tmp)) {
                            @unlink($tmp);
                        }
                    } finally {
                        imagedestroy($dst);
                    }
                }
            } finally {
                imagedestroy($src);
            }
        }
    }

    if (!$reencoded && !lh_binary_strip_metadata($path, $mime)) {
        @unlink($path);
        throw new RuntimeException('无法安全剥离图片的隐私元数据（请启用 PHP GD 扩展或检查图片完整性），已拒绝保存。');
    }
}

/**
 * 保存单张图片到 public/uploads/<subdir>/
 */
function lh_save_single_upload(array $file, string $subDir, string $prefix, int $maxBytes = 10485760, bool $privatePostMedia = false): string
{
    $validated = lh_validate_image_upload($file, $maxBytes);
    $dir = $privatePostMedia ? lh_private_uploads_dir($subDir) : LH_UPLOADS_DIR . '/' . trim($subDir, '/');
    lh_ensure_dir($dir, $privatePostMedia ? 0750 : 0755);

    $filename = $prefix . '_' . bin2hex(random_bytes(8)) . '.' . $validated['extension'];
    $dest = $dir . '/' . $filename;
    if (!@move_uploaded_file($validated['tmp_name'], $dest)) {
        throw new RuntimeException('无法保存上传的图片，请检查 public/uploads 目录写入权限。');
    }
    lh_reencode_strip_exif($dest, $validated['mime']);
    @chmod($dest, $privatePostMedia ? 0600 : 0644);
    return $privatePostMedia ? lh_post_media_url($filename) : 'uploads/' . trim($subDir, '/') . '/' . $filename;
}

/**
 * 批量上传照片墙图片并生成缩略图/预览图
 */
function lh_upload_photo_wall_batch(array $files, ?array $previews = null, ?array $thumbs = null): array
{
    $baseDir = LH_UPLOADS_DIR . '/photo_wall';
    foreach ([$baseDir, $baseDir . '/thumbs', $baseDir . '/previews'] as $dir) {
        lh_ensure_dir($dir, 0755);
    }

    $photos = [];
    $warnings = [];
    $names = array_slice((array) ($files['name'] ?? []), 0, 8, true);

    foreach ($names as $idx => $origName) {
        $single = [
            'name'     => $origName,
            'type'     => $files['type'][$idx] ?? '',
            'tmp_name' => $files['tmp_name'][$idx] ?? '',
            'error'    => $files['error'][$idx] ?? UPLOAD_ERR_NO_FILE,
            'size'     => $files['size'][$idx] ?? 0,
        ];
        try {
            $validated = lh_validate_image_upload($single, 12582912);
        } catch (InvalidArgumentException $e) {
            $warnings[] = lh_limit_str((string) $origName, 60) . '：' . $e->getMessage();
            continue;
        }

        $stem = 'photo_' . bin2hex(random_bytes(10));
        $filename = $stem . '.' . $validated['extension'];
        $dest = $baseDir . '/' . $filename;
        if (!@move_uploaded_file($validated['tmp_name'], $dest)) {
            $warnings[] = lh_limit_str((string) $origName, 60) . '：文件保存失败';
            continue;
        }
        lh_reencode_strip_exif($dest, $validated['mime']);
        @chmod($dest, 0644);

        // 剥离元数据后默认图注留空，避免泄露原文件名
        $photo = [
            'id'      => $stem,
            'url'     => 'uploads/photo_wall/' . $filename,
            'caption' => '',
        ];

        // 缩略图
        $thumbSaved = null;
        if (is_array($thumbs) && isset($thumbs['tmp_name'][$idx])) {
            try {
                $tSingle = [
                    'name'     => $thumbs['name'][$idx] ?? 'thumb',
                    'tmp_name' => $thumbs['tmp_name'][$idx] ?? '',
                    'error'    => $thumbs['error'][$idx] ?? UPLOAD_ERR_NO_FILE,
                    'size'     => $thumbs['size'][$idx] ?? 0,
                ];
                $tVal = lh_validate_image_upload($tSingle, 2097152, 1200);
                $tDest = $baseDir . '/thumbs/' . $stem . '.' . $tVal['extension'];
                if (@move_uploaded_file($tVal['tmp_name'], $tDest)) {
                    lh_reencode_strip_exif($tDest, $tVal['mime'], 1200);
                    @chmod($tDest, 0644);
                    $thumbSaved = $tDest;
                }
            } catch (Throwable $e) {
            }
        }
        if (!$thumbSaved) {
            $thumbSaved = lh_resize_image($dest, $baseDir . '/thumbs/' . $stem, 800);
        }
        if ($thumbSaved) {
            $photo['thumbnail'] = 'uploads/photo_wall/thumbs/' . basename($thumbSaved);
        } else {
            $warnings[] = lh_limit_str((string) $origName, 60) . '：已保留原图，未能生成缩略图（服务器可能未开启 GD 扩展）';
        }

        // 预览图（保留 GIF 动图原始文件）
        if ($validated['mime'] !== 'image/gif') {
            $prevSaved = null;
            if (is_array($previews) && isset($previews['tmp_name'][$idx])) {
                try {
                    $pSingle = [
                        'name'     => $previews['name'][$idx] ?? 'preview',
                        'tmp_name' => $previews['tmp_name'][$idx] ?? '',
                        'error'    => $previews['error'][$idx] ?? UPLOAD_ERR_NO_FILE,
                        'size'     => $previews['size'][$idx] ?? 0,
                    ];
                    $pVal = lh_validate_image_upload($pSingle, 5242880, 2600);
                    $pDest = $baseDir . '/previews/' . $stem . '.' . $pVal['extension'];
                    if (@move_uploaded_file($pVal['tmp_name'], $pDest)) {
                        lh_reencode_strip_exif($pDest, $pVal['mime'], 2600);
                        @chmod($pDest, 0644);
                        $prevSaved = $pDest;
                    }
                } catch (Throwable $e) {
                }
            }
            if (!$prevSaved) {
                $prevSaved = lh_resize_image($dest, $baseDir . '/previews/' . $stem, 2400);
            }
            if ($prevSaved && filesize($prevSaved) < filesize($dest)) {
                $photo['preview_url'] = 'uploads/photo_wall/previews/' . basename($prevSaved);
            } elseif ($prevSaved && is_file($prevSaved)) {
                @unlink($prevSaved);
            }
        }

        $photos[] = $photo;
    }

    return ['photos' => $photos, 'warnings' => $warnings];
}
