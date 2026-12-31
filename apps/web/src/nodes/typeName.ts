// A Node type as people read it: "trigger" is "Trigger".
export const typeName = (type: string): string => type.charAt(0).toUpperCase() + type.slice(1)
