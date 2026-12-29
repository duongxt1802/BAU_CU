import { percentage, remainingCount } from "./report-math.js";

export type ClassRef = { id: string; code: string; name: string } | null;

export type ClassCountBucket = {
  classId: string | null;
  classCode: string;
  className: string;
  eligibleCount: number;
  participationCount: number;
};

export function classKey(classInfo: ClassRef) {
  return classInfo?.id || "UNASSIGNED";
}

export function classLabel(classInfo: ClassRef) {
  return classInfo
    ? { classId: classInfo.id, classCode: classInfo.code, className: classInfo.name }
    : { classId: null, classCode: "CHUA_PHAN_LOP", className: "Chưa phân lớp" };
}

export function createClassBucket(classInfo: ClassRef): ClassCountBucket {
  return { ...classLabel(classInfo), eligibleCount: 0, participationCount: 0 };
}

export function withClassTurnout(item: ClassCountBucket) {
  return {
    ...item,
    notVotedCount: remainingCount(item.eligibleCount, item.participationCount),
    turnoutPercentage: percentage(item.participationCount, item.eligibleCount)
  };
}

export function sortClassRows<T extends { classCode: string }>(rows: T[]) {
  return rows.sort((left, right) => left.classCode.localeCompare(right.classCode, "vi"));
}
