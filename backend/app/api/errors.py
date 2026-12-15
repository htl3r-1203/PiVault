"""Fehler der Tresor-API: maschinenlesbarer Code plus allgemeine Meldung, nie mit Nutzerdaten."""

from fastapi import Request
from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.message = message


def not_found() -> ApiError:
    # Gleiche Antwort für "gibt es nicht" und "gehört jemand anderem": kein Hinweis auf fremde Daten
    return ApiError(404, "not_found", "Nicht gefunden.")


def id_conflict() -> ApiError:
    # Bewusst ohne Hinweis, ob die ID bei diesem oder einem anderen Benutzer vergeben ist
    return ApiError(409, "id_conflict", "Diese ID ist bereits vergeben.")


def revision_conflict() -> ApiError:
    return ApiError(409, "revision_conflict", "Die Ressource wurde zwischenzeitlich geändert (veraltete Revision).")


def limit_reached(message: str) -> ApiError:
    return ApiError(409, "limit_reached", message)


def no_key_bundle() -> ApiError:
    return ApiError(409, "no_key_bundle", "Der Tresor ist noch nicht eingerichtet (kein Schlüsselpaket).")


def key_bundle_exists() -> ApiError:
    return ApiError(409, "key_bundle_exists", "Es existiert bereits ein Schlüsselpaket.")


async def api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.message, "code": exc.code})
