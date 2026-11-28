"""PulseStream - servidor web y backend yt-dlp.

Ejecución local:
    python -m pip install -U yt-dlp
    python server.py

Abre http://localhost:8000

Para desplegar detrás de un servicio de hosting, el servidor utiliza las
variables HOST y PORT cuando están definidas.
"""

import json
import mimetypes
import os
import shutil
import tempfile
import threading
import webbrowser
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, urlparse, parse_qs

try:
    import yt_dlp
    YTDLP_AVAILABLE = True
except ImportError:
    yt_dlp = None
    YTDLP_AVAILABLE = False

BASE_DIR = Path(__file__).parent.resolve()
DATA_DIR = BASE_DIR / "data"
MUSIC_DIR = BASE_DIR / "Musica"  # Se conserva para la API antigua por lotes.
DATABASE_FILE = DATA_DIR / "biblioteca.json"

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
MAX_PLAYLIST_ITEMS = int(os.environ.get("PULSESTREAM_MAX_ITEMS", "200"))
MAX_REQUEST_BYTES = 8 * 1024 * 1024

DATA_DIR.mkdir(parents=True, exist_ok=True)
MUSIC_DIR.mkdir(parents=True, exist_ok=True)

PALABRAS_EXCLUIDAS_DEFAULT = [
    "#shorts",
    "shorts",
    "detrás de cámaras",
    "behind the scenes",
    "entrevista",
    "interview",
    "vlog",
    "trailer",
]

FORMATOS_PERMITIDOS = {"mp3", "m4a", "wav", "mp4"}
BIBLIOTECA_LOCK = threading.RLock()
COOKIES_LOCK = threading.RLock()

COOKIES_SOURCE = Path(os.environ.get("YTDLP_COOKIES_FILE", "/etc/secrets/cookies.txt"))
COOKIES_RUNTIME = Path(tempfile.gettempdir()) / "pulsestream_cookies.txt"


def obtener_cookiefile():
    """Copia las cookies a /tmp (escritura permitida) y devuelve su ruta."""
    with COOKIES_LOCK:
        if COOKIES_SOURCE.exists() and COOKIES_SOURCE.stat().st_size > 0:
            shutil.copyfile(COOKIES_SOURCE, COOKIES_RUNTIME)
            return str(COOKIES_RUNTIME)
    return None


def cargar_biblioteca():
    """Carga la biblioteca y recupera una estructura vacía si no existe."""
    with BIBLIOTECA_LOCK:
        if not DATABASE_FILE.exists():
            return {"artistas": {}}
        try:
            contenido = json.loads(DATABASE_FILE.read_text(encoding="utf-8"))
            if not isinstance(contenido, dict):
                return {"artistas": {}}
            if not isinstance(contenido.get("artistas"), dict):
                contenido["artistas"] = {}
            return contenido
        except (json.JSONDecodeError, OSError):
            return {"artistas": {}}


def guardar_biblioteca(biblioteca):
    """Guarda el JSON mediante un archivo temporal para reducir corrupción."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    temporal = DATABASE_FILE.with_suffix(".json.tmp")
    with BIBLIOTECA_LOCK:
        temporal.write_text(
            json.dumps(biblioteca, ensure_ascii=False, indent=4),
            encoding="utf-8",
        )
        temporal.replace(DATABASE_FILE)


def formatear_duracion(segundos):
    if not isinstance(segundos, (int, float)) or segundos < 0:
        return "--:--"
    minutos = int(segundos) // 60
    segs = int(segundos) % 60
    horas = minutos // 60
    minutos = minutos % 60
    if horas:
        return f"{horas:02d}:{minutos:02d}:{segs:02d}"
    return f"{minutos:02d}:{segs:02d}"


def validar_url(url):
    url = (url or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Introduce un enlace válido que comience con http:// o https://.")

    # yt-dlp no descarga el contenido de Spotify directamente. Evitamos que
    # la interfaz parezca estar analizando una fuente que no es compatible.
    if parsed.netloc.lower().endswith("spotify.com"):
        raise ValueError(
            "yt-dlp no puede extraer directamente canciones de Spotify. "
            "Usa un enlace de YouTube u otra fuente compatible."
        )
    return url


def analizar_canal(url):
    if not YTDLP_AVAILABLE:
        raise RuntimeError(
            "La librería yt-dlp no está instalada. Ejecuta: "
            "python -m pip install -U yt-dlp"
        )

    url = validar_url(url)
    opciones = {
        "extract_flat": True,
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": True,
        "playlistend": MAX_PLAYLIST_ITEMS,
        "socket_timeout": 25,
        "retries": 3,
        "extractor_retries": 3,
    }

    cookiefile = obtener_cookiefile()
    if cookiefile:
        opciones["cookiefile"] = cookiefile

    try:
        with yt_dlp.YoutubeDL(opciones) as extractor:
            info = extractor.extract_info(url, download=False)
    except Exception as exc:
        raise RuntimeError(f"yt-dlp no pudo analizar el enlace: {exc}") from exc

    if not info:
        raise ValueError(
            "La fuente no devolvió publicaciones. Comprueba el enlace y que el contenido sea público."
        )
    return info


def iterar_entradas(info):
    """Aplana playlists/canales anidados sin modificar la lista original."""
    if not isinstance(info, dict):
        return

    entradas = info.get("entries")
    if entradas is not None:
        for entrada in entradas or []:
            yield from iterar_entradas(entrada)
        return

    if info.get("id") or info.get("url"):
        yield info


def obtener_publicaciones(info, aplicar_filtro=True):
    publicaciones = []
    excluidas_count = 0
    vistos = set()

    canal_autor = (
        info.get("uploader")
        or info.get("channel")
        or info.get("playlist_title")
        or info.get("title")
        or "Artista / Canal"
    )

    for entrada in iterar_entradas(info):
        titulo = str(entrada.get("title") or "Sin título").strip()
        video_id = entrada.get("id")
        entrada_url = entrada.get("webpage_url") or entrada.get("url") or ""

        if not video_id and entrada_url:
            parsed = urlparse(str(entrada_url))
            if parsed.query:
                video_id = parse_qs(parsed.query).get("v", [None])[0]
            if not video_id and parsed.netloc:
                partes = [parte for parte in parsed.path.split("/") if parte]
                if partes:
                    video_id = partes[-1]

        if not video_id:
            continue

        video_id = str(video_id)
        if video_id in vistos:
            continue
        vistos.add(video_id)

        if titulo in ("[Private video]", "[Deleted video]"):
            continue

        titulo_lower = titulo.casefold()
        es_excluida = any(
            palabra.casefold() in titulo_lower
            for palabra in PALABRAS_EXCLUIDAS_DEFAULT
        )
        if aplicar_filtro and es_excluida:
            excluidas_count += 1
            continue

        duracion_seg = entrada.get("duration")
        if isinstance(duracion_seg, (int, float)):
            estimado_mb = round((duracion_seg * 0.042), 1)
        else:
            estimado_mb = 8.5

        # Para resultados planos de YouTube, la URL suele ser solo el ID.
        if str(entrada_url).startswith(("http://", "https://")):
            url_publicacion = str(entrada_url)
        else:
            url_publicacion = f"https://www.youtube.com/watch?v={video_id}"

        publicaciones.append({
            "id": video_id,
            "title": titulo,
            "titulo": titulo,
            "author": (
                entrada.get("uploader")
                or entrada.get("channel")
                or canal_autor
            ),
            "duration": formatear_duracion(duracion_seg),
            "sizeMB": estimado_mb,
            "url": url_publicacion,
        })

    return publicaciones, excluidas_count


def registrar_artista_en_biblioteca(nombre, url, publicaciones):
    nombre = (nombre or "Artista desconocido").strip()[:160]
    biblioteca = cargar_biblioteca()
    artistas = biblioteca.setdefault("artistas", {})

    artista = artistas.setdefault(
        nombre,
        {
            "url": url,
            "fecha_registro": datetime.now().astimezone().isoformat(),
            "publicaciones": {},
        },
    )
    if url:
        artista["url"] = url

    publicaciones_artista = artista.setdefault("publicaciones", {})
    nuevas = 0

    for pub in publicaciones:
        if not isinstance(pub, dict):
            continue
        vid = str(pub.get("id") or "").strip()
        if not vid:
            continue
        if vid not in publicaciones_artista:
            nuevas += 1
            publicaciones_artista[vid] = {
                "id": vid,
                "titulo": pub.get("titulo") or pub.get("title") or "Sin título",
                "url": pub.get("url") or f"https://www.youtube.com/watch?v={vid}",
                "fecha_detectada": datetime.now().astimezone().isoformat(),
                "estado": "pendiente",
            }

    guardar_biblioteca(biblioteca)
    return {
        "total_artista": len(publicaciones_artista),
        "nuevas_registradas": nuevas,
    }


def actualizar_estado_publicacion(video_id, estado):
    biblioteca = cargar_biblioteca()
    actualizado = False

    for artista in biblioteca.get("artistas", {}).values():
        publicaciones = artista.get("publicaciones", {})
        if video_id in publicaciones:
            publicaciones[video_id]["estado"] = estado
            actualizado = True

    if actualizado:
        guardar_biblioteca(biblioteca)
    return actualizado


def opciones_descarga(item, formato, outtmpl):
    if formato not in FORMATOS_PERMITIDOS:
        raise ValueError(f"Formato no permitido: {formato}")

    base = {
        "outtmpl": outtmpl,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "windowsfilenames": True,
        "retries": 3,
        "fragment_retries": 3,
        "socket_timeout": 30,
    }

    if formato in ("mp3", "m4a", "wav"):
        base.update({
            "format": "bestaudio/best",
            "postprocessors": [{
                "key": "FFmpegExtractAudio",
                "preferredcodec": formato,
                "preferredquality": "320" if formato == "mp3" else "0",
            }],
        })
    else:
        base.update({
            "format": "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
            "merge_output_format": "mp4",
        })

    cookiefile = obtener_cookiefile()
    if cookiefile:
        base["cookiefile"] = cookiefile

    return base


def descargar_archivo_temporal(item, formato="mp3"):
    """Descarga un elemento a una carpeta temporal para enviarlo al navegador."""
    if not YTDLP_AVAILABLE:
        raise RuntimeError("yt-dlp no está instalado en el servidor.")

    if not isinstance(item, dict):
        raise ValueError("No se recibió una publicación válida.")

    formato = str(formato or "mp3").lower()
    if formato not in FORMATOS_PERMITIDOS:
        raise ValueError("Formato no permitido.")

    video_id = str(item.get("id") or "").strip()
    url = item.get("url") or (
        f"https://www.youtube.com/watch?v={video_id}" if video_id else ""
    )
    url = validar_url(url)

    temporal = tempfile.TemporaryDirectory(prefix="pulsestream_")
    directorio = Path(temporal.name)
    outtmpl = str(directorio / "%(title)s [%(id)s].%(ext)s")

    try:
        opciones = opciones_descarga(item, formato, outtmpl)
        with yt_dlp.YoutubeDL(opciones) as ydl:
            ydl.download([url])

        archivos = [
            archivo for archivo in directorio.iterdir()
            if archivo.is_file() and archivo.suffix.lower() == f".{formato}"
        ]

        if not archivos:
            archivos = [archivo for archivo in directorio.iterdir() if archivo.is_file()]

        if not archivos:
            raise RuntimeError(
                "yt-dlp terminó, pero no generó un archivo. "
                "Comprueba que la publicación esté disponible y que FFmpeg esté instalado."
            )

        archivo_final = max(archivos, key=lambda archivo: archivo.stat().st_size)
        if archivo_final.stat().st_size <= 0:
            raise RuntimeError("El archivo descargado está vacío.")

        return temporal, archivo_final

    except Exception:
        temporal.cleanup()
        raise


def descargar_publicaciones_ytdlp(items, formato="mp3"):
    """Compatibilidad con el endpoint antiguo: guarda en ./Musica."""
    if not YTDLP_AVAILABLE:
        raise RuntimeError("yt-dlp no está instalado.")

    formato = str(formato or "mp3").lower()
    if formato not in FORMATOS_PERMITIDOS:
        raise ValueError("Formato no permitido.")

    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    resultados = []

    for item in items:
        try:
            temporal, archivo = descargar_archivo_temporal(item, formato)
            try:
                destino = MUSIC_DIR / archivo.name
                shutil.copy2(archivo, destino)
                estado = "descargado"
            finally:
                temporal.cleanup()
        except Exception as exc:
            estado = f"error: {exc}"

        video_id = str(item.get("id") or "")
        if video_id:
            actualizar_estado_publicacion(video_id, estado)
        resultados.append({
            "id": video_id,
            "titulo": item.get("title") or item.get("titulo"),
            "estado": estado,
        })

    return resultados


class PulseStreamHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        # Evita que el navegador conserve HTML/JS antiguos fuera del control
        # explícito de la versión del Service Worker.
        ruta = urlparse(self.path).path.lower()
        if ruta.endswith((".html", ".js", ".css", ".json")) or ruta in ("/", ""):
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        super().end_headers()

    def _send_json(self, payload, status=200):
        cuerpo = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def _read_json(self):
        try:
            longitud = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Longitud de solicitud inválida.")
        if longitud < 0 or longitud > MAX_REQUEST_BYTES:
            raise ValueError("La solicitud es demasiado grande.")
        cuerpo = self.rfile.read(longitud) if longitud else b"{}"
        try:
            datos = json.loads(cuerpo.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("El cuerpo de la solicitud no contiene JSON válido.") from exc
        if not isinstance(datos, dict):
            raise ValueError("El cuerpo JSON debe ser un objeto.")
        return datos

    def do_GET(self):
        ruta = urlparse(self.path).path

        if ruta == "/api/status":
            self._send_json({
                "ok": True,
                "ytdlp": YTDLP_AVAILABLE,
                "ffmpeg": shutil.which("ffmpeg") is not None,
                "cookies": COOKIES_SOURCE.exists() and COOKIES_SOURCE.stat().st_size > 0,
                "max_items": MAX_PLAYLIST_ITEMS,
            })
            return

        if ruta == "/api/biblioteca":
            self._send_json(cargar_biblioteca())
            return

        if ruta == "/healthz":
            self._send_json({"ok": True})
            return

        super().do_GET()

    def do_POST(self):
        ruta = urlparse(self.path).path
        try:
            data = self._read_json()
        except ValueError as exc:
            self._send_json({"ok": False, "error": str(exc)}, 400)
            return

        if ruta == "/api/analizar":
            url = (data.get("url") or "").strip()
            try:
                info = analizar_canal(url)
                # Se devuelven todas las publicaciones para que el checkbox
                # del filtro en el navegador pueda activarse/desactivarse sin
                # volver a analizar el canal.
                publicaciones, _ = obtener_publicaciones(info, aplicar_filtro=False)
                _, excluidas = obtener_publicaciones(info, aplicar_filtro=True)

                artista_nombre = (
                    (data.get("artista") or "").strip()
                    or info.get("uploader")
                    or info.get("channel")
                    or info.get("playlist_title")
                    or info.get("title")
                    or "Artista desconocido"
                )

                self._send_json({
                    "ok": True,
                    "artista": artista_nombre,
                    "url": url,
                    "total_encontradas": len(publicaciones),
                    "excluidas_por_filtro": excluidas,
                    "publicaciones": publicaciones,
                })
            except Exception as err:
                self._send_json({"ok": False, "error": str(err)}, 500)
            return

        if ruta == "/api/registrar":
            nombre = (data.get("artista") or "Artista desconocido").strip()
            url = (data.get("url") or "").strip()
            publicaciones = data.get("publicaciones") or []
            if not isinstance(publicaciones, list):
                self._send_json({"ok": False, "error": "La lista de publicaciones no es válida."}, 400)
                return
            try:
                resultado = registrar_artista_en_biblioteca(nombre, url, publicaciones)
                self._send_json({
                    "ok": True,
                    "artista": nombre,
                    **resultado,
                    "biblioteca": cargar_biblioteca(),
                })
            except Exception as err:
                self._send_json({"ok": False, "error": str(err)}, 500)
            return

        if ruta == "/api/estado":
            video_id = str(data.get("id") or "").strip()
            estado = data.get("estado")
            if not video_id or estado not in ("descargado", "pendiente"):
                self._send_json({"ok": False, "error": "Datos de estado inválidos."}, 400)
                return
            actualizado = actualizar_estado_publicacion(video_id, estado)
            self._send_json({"ok": True, "actualizado": actualizado})
            return

        if ruta == "/api/descargar-archivo":
            temporal = None
            response_started = False
            try:
                temporal, archivo = descargar_archivo_temporal(
                    data.get("item") or {},
                    data.get("formato") or "mp3",
                )
                nombre = archivo.name
                nombre_ascii = (
                    nombre.encode("ascii", "ignore").decode("ascii")
                    .replace('"', "")
                    .replace("\\", "_")
                ) or f"pulsestream.{archivo.suffix.lstrip('.')}"

                self.send_response(200)
                self.send_header(
                    "Content-Type",
                    mimetypes.guess_type(nombre)[0] or "application/octet-stream",
                )
                self.send_header("Content-Length", str(archivo.stat().st_size))
                self.send_header(
                    "Content-Disposition",
                    f"attachment; filename=\"{nombre_ascii}\"; filename*=UTF-8''{quote(nombre)}",
                )
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                response_started = True

                with archivo.open("rb") as fuente:
                    shutil.copyfileobj(fuente, self.wfile, length=1024 * 1024)

            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as err:
                # Solo enviar JSON si todavía no se inició la respuesta binaria.
                if not response_started:
                    try:
                        self._send_json({"ok": False, "error": str(err)}, 500)
                    except (BrokenPipeError, ConnectionResetError):
                        pass
            finally:
                if temporal is not None:
                    temporal.cleanup()
            return

        # Endpoint antiguo: descarga el lote completo a ./Musica.
        if ruta == "/api/descargar":
            items = data.get("items") or []
            formato = data.get("formato") or "mp3"
            if not isinstance(items, list):
                self._send_json({"ok": False, "error": "La lista de archivos no es válida."}, 400)
                return
            try:
                resultados = descargar_publicaciones_ytdlp(items, formato=formato)
                self._send_json({
                    "ok": True,
                    "music_dir": str(MUSIC_DIR),
                    "resultados": resultados,
                })
            except Exception as err:
                self._send_json({"ok": False, "error": str(err)}, 500)
            return

        self._send_json({"ok": False, "error": "Ruta no encontrada."}, 404)


def main():
    mimetypes.add_type("application/manifest+json", ".json")
    mimetypes.add_type("application/javascript", ".js")

    servidor = ThreadingHTTPServer((HOST, PORT), PulseStreamHandler)
    servidor.daemon_threads = True

    cookies_activas = COOKIES_SOURCE.exists() and COOKIES_SOURCE.stat().st_size > 0

    print("=" * 58)
    print("  PULSESTREAM PWA + YT-DLP SERVER")
    print("=" * 58)
    print(f"  Host              : {HOST}")
    print(f"  Puerto            : {PORT}")
    print(f"  yt-dlp activo     : {'SÍ' if YTDLP_AVAILABLE else 'NO'}")
    print(f"  FFmpeg activo     : {'SÍ' if shutil.which('ffmpeg') else 'NO'}")
    print(f"  Cookies activas   : {'SÍ' if cookies_activas else 'NO'}")
    print(f"  Biblioteca        : {DATABASE_FILE}")
    print("=" * 58)

    if HOST in ("127.0.0.1", "localhost"):
        try:
            webbrowser.open(f"http://localhost:{PORT}")
        except Exception:
            pass

    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")
    finally:
        servidor.server_close()


if __name__ == "__main__":
    main()