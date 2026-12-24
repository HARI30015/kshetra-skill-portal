"""Lecturer-assigned tasks: teacher assigns, student completes."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from supabase import Client

from deps import get_current_profile, get_supabase, require_lecturer

router = APIRouter(prefix="/lecturer-tasks", tags=["lecturer-tasks"])


class TaskCreate(BaseModel):
    title: str
    description: str | None = None
    topic: str | None = None
    due_date: str | None = None
    student_id: str | None = None  # None = all students


@router.post("")
def assign_task(body: TaskCreate, lecturer: dict = Depends(require_lecturer), db: Client = Depends(get_supabase)):
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Task title is required")
    if body.student_id:
        targets = [body.student_id]
    else:
        rows = db.table("profiles").select("id").eq("role", "student").execute().data or []
        targets = [r["id"] for r in rows]
    if not targets:
        raise HTTPException(status_code=400, detail="No students to assign")
    payload = [{
        "lecturer_id": lecturer["id"], "student_id": sid, "title": title,
        "description": (body.description or "").strip() or None,
        "topic": (body.topic or "").strip() or None,
        "due_date": body.due_date or None,
    } for sid in targets]
    resp = db.table("lecturer_tasks").insert(payload).execute()
    return {"assigned": len(resp.data or [])}


@router.get("")
def list_tasks(profile: dict = Depends(get_current_profile), db: Client = Depends(get_supabase)):
    q = db.table("lecturer_tasks").select("*").order("created_at", desc=True).limit(200)
    if profile.get("role") != "lecturer":
        q = q.eq("student_id", profile["id"])
    return {"tasks": q.execute().data or []}


@router.post("/{task_id}/complete")
def complete_task(task_id: str, profile: dict = Depends(get_current_profile), db: Client = Depends(get_supabase)):
    resp = (db.table("lecturer_tasks")
            .update({"is_completed": True, "completed_at": datetime.now(timezone.utc).isoformat()})
            .eq("id", task_id).eq("student_id", profile["id"]).execute())
    if not resp.data:
        raise HTTPException(status_code=404, detail="Task not found")
    return resp.data[0]


@router.delete("/{task_id}")
def delete_task(task_id: str, lecturer: dict = Depends(require_lecturer), db: Client = Depends(get_supabase)):
    db.table("lecturer_tasks").delete().eq("id", task_id).execute()
    return {"deleted": True}
