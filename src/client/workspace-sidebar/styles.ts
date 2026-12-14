export const WORKSPACE_SIDEBAR_STYLES = `
.dsh-wt-sidebar{min-width:0;min-height:0;display:flex;flex-direction:column;gap:4px;font-size:13px;color:inherit}
.dsh-wt-sidebar header{display:flex;align-items:center;gap:4px;padding:3px 8px;color:var(--dsw-alias-text-secondary,inherit)}
.dsh-wt-sidebar header>span{flex:1}
.dsh-wt-sidebar button{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;border-radius:6px}
.dsh-wt-sidebar button:not(:disabled):hover,.dsh-wt-sidebar [aria-current=page]{background:color-mix(in srgb,currentColor 9%,transparent)}
.dsh-wt-sidebar button:disabled{opacity:.5;cursor:default}
.dsh-wt-sidebar :focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,Highlight);outline-offset:-2px}
.dsh-wt-sidebar header>button,.dsh-wt-sidebar-project>button:not(.dsh-wt-sidebar-open),.dsh-wt-sidebar-more{padding:4px;display:grid;place-items:center;flex:none}
.dsh-wt-sidebar header>select,.dsh-wt-sidebar input{min-width:0;color:inherit;font:inherit;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:6px;background:transparent;padding:3px 5px}
.dsh-wt-sidebar>input{margin:0 8px}
.dsh-wt-sidebar-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 4px 8px}
.dsh-wt-sidebar-project,.dsh-wt-sidebar li,.dsh-wt-sidebar-loose>span{display:flex;align-items:center;gap:2px;min-width:0}
.dsh-wt-sidebar li[data-archived]{opacity:.65}
.dsh-wt-sidebar ul{padding:0 0 0 16px;margin:0;list-style:none}
.dsh-wt-sidebar .dsh-wt-sidebar-open{display:flex;align-items:center;gap:7px;padding:6px 5px;flex:1;min-width:0;text-align:left}
.dsh-wt-sidebar-open>span:not(.dsh-wt-sidebar-running){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-wt-sidebar svg,.dsh-wt-sidebar small{flex:none}
.dsh-wt-sidebar-branch,.dsh-wt-sidebar small{color:var(--dsw-alias-state-business-primary,LinkText)}
.dsh-wt-sidebar-running{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary,Highlight)}
.dsh-wt-sidebar-more{opacity:.65}
.dsh-wt-sidebar-loose>span,.dsh-wt-sidebar p{padding:4px 7px;margin:0}
.dsh-wt-directory-list{display:grid;max-height:230px;overflow:auto}
.dsh-wt-directory-list>button{display:flex;align-items:center;gap:8px;padding:5px;text-align:start}
`
