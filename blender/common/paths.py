from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEX = ROOT / "assets" / "textures"  # Poly Haven 照片掃描 PBR 材質（CC0），2k diffuse / normal(GL) / roughness
DATA = ROOT / "data"
RENDERS = ROOT / "renders"
WEB_PUBLIC = ROOT / "web" / "public"


def web_scene_dir(scene_id):
    """網頁端場景素材資料夾 web/public/scenes/<id>/（不存在則建立）。"""
    d = WEB_PUBLIC / "scenes" / scene_id
    d.mkdir(parents=True, exist_ok=True)
    return d
