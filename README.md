# Video Downloader

Bu proje, `m3u8` tabanli HLS video linklerini indirir. `ffmpeg` kuruluysa video ve sesi birlikte `mp4` veya `mkv` olarak kaydeder. Ayrica JSON manifest dosyasina gore videolari ve dokumanlari hiyerarsik klasor yapisinda saklayabilir.

## Kullanım

Tek URL:

```powershell
node downloader.js --url "https://ornek.com/video.m3u8"
```

MP4 formatinda:

```powershell
node downloader.js --url "https://ornek.com/video.m3u8" --format mp4
```

Birden fazla URL:

```powershell
node downloader.js --file links.txt
```

JSON manifest ile kurs bazli indirme:

```powershell
node downloader.js --json courses.json --format mp4
```

Referer / cookie gereken linkler:

```powershell
node downloader.js --url "https://ornek.com/video.m3u8" --referer "https://ornek.com/" --origin "https://ornek.com" --cookie "token=..."
```

## Notlar

- Ciktilar varsayilan olarak `downloads/` klasorune yazilir.
- Arac once master playlist varsa en yuksek kaliteyi secer.
- `ffmpeg` varsa ses ve video birlikte daha saglam sekilde kaydedilir.
- `ffmpeg` yoksa sadece basit, sifresiz ve sesi ayni akista olan HLS playlistleri yedek modda indirilebilir.
- JSON modunda klasor yapisi `Kurs / Icerik / video.mp4` ve `Kurs / Icerik / Documents / ...` seklindedir.
- Dokumanlar gelen `content-disposition`, URL ve `content-type` bilgisine gore uygun uzantiyla kaydedilir.
- Bu araci sadece indirme yetkin olan icerikler icin kullan.
