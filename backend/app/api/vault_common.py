"""Gemeinsame Bausteine der Tresor-Endpunkte (Schlüsselpaket, Tresore, Einträge).

Gleichzeitige Anfragen
----------------------
Jede schreibende Anfrage sperrt zuerst die Zeile des Benutzers (`SELECT ... FOR UPDATE`). Damit laufen alle
Änderungen EINES Benutzers nacheinander (Sperrreihenfolge immer Benutzer -> Tresor -> Eintrag, keine
Deadlocks durch gegenläufige Reihenfolge). Erst NACH dieser Sperre wird gezählt (Limits) und geprüft, und die
Transaktion beginnt dafür neu: Ein bei der Anmeldung entstandener Lese-Schnappschuss (REPEATABLE READ) würde
sonst Änderungen verpassen, die zwischenzeitlich festgeschrieben wurden. Zusätzlich sind alle Änderungen selbst
atomar (`UPDATE ... WHERE revision = ?`, `DELETE ... WHERE revision = ?`), sie hängen also nicht allein an der Sperre.
"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import AuthContext
from app.api.errors import ApiError, id_conflict, no_key_bundle
from app.db.models import User

MYSQL_DUPLICATE_KEY = 1062


def iso(value: datetime) -> str:
    """DATETIME-Werte sind UTC (naiv gespeichert, siehe core/security.utcnow)."""
    return value.replace(microsecond=0).isoformat() + "Z"


def begin_user_write(db: Session, ctx: AuthContext, *, require_key_bundle: bool = False) -> int:
    """Startet eine schreibende Transaktion: Benutzerzeile sperren. Liefert die Benutzer-ID.

    Optional wird verlangt, dass das Schlüsselpaket eingerichtet ist (sonst 409). Ohne Schlüsselpaket gibt es
    keinen Tresorschlüssel, mit dem der Client überhaupt etwas Sinnvolles verschlüsseln könnte.
    """
    user_id = ctx.user.id  # vor dem Commit lesen: danach wäre das Objekt abgelaufen
    db.commit()  # Schnappschuss der Authentifizierung beenden, Transaktion beginnt mit der Sperre neu
    bundle_salt = db.execute(
        select(User.master_kdf_salt).where(User.id == user_id).with_for_update()
    ).one_or_none()
    if bundle_salt is None:  # Benutzer wurde zwischenzeitlich gelöscht
        db.rollback()
        raise ApiError(401, "unauthorized", "Nicht angemeldet.")
    if require_key_bundle and bundle_salt[0] is None:
        db.rollback()
        raise no_key_bundle()
    return user_id


def is_duplicate_key(exc: IntegrityError) -> bool:
    args = getattr(exc.orig, "args", ())
    return bool(args) and args[0] == MYSQL_DUPLICATE_KEY


def raise_id_conflict_or_reraise(db: Session, exc: IntegrityError):
    """Doppelte ID -> generisches 409; jeder andere Integritätsfehler ist ein Serverfehler (500)."""
    db.rollback()
    if is_duplicate_key(exc):
        raise id_conflict() from None
    raise exc
