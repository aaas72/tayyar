"use client";

import type { Repository } from "@tayyar/shared";
import { ChevronDownIcon, CodeIcon, DownloadIcon } from "@/components/icons";
import { Menu, MenuDivider, MenuHeading, menuItemClass } from "@/components/ui";
import { useMessages } from "@/i18n";
import { downloadHref } from "@/lib/release";
import { CloneBox } from "./clone-box";
import { fill } from "@/i18n/fill";

/**
 * The "Code" button of the code page (ADR-063, as on GitHub): clone addresses, then zip or
 * tar.gz of the branch, tag or commit (ADR-044 §8). Downloads are plain links: the browser saves them.
 */
export function CodeMenu({ repo, refName }: { repo: Repository; refName: string }) {
  const t = useMessages().code.clone;
  return (
    <Menu
      label={t.menu(refName)}
      width="w-[22rem]"
      closeOnSelect={false}
      summaryClassName="h-8 gap-1.5 border border-transparent bg-primary px-3 text-sm font-medium text-on-primary shadow-sm hover:bg-primary-hover"
      summary={
        <>
          <CodeIcon /> {t.button} <ChevronDownIcon />
        </>
      }
    >
      <div className="px-3 pt-2 pb-3">
        <CloneBox repo={repo} />
      </div>
      <MenuDivider />
      <MenuHeading>
        {fill(t.downloadSource, { ref: <span className="font-mono">{refName}</span> })}
      </MenuHeading>
      <a href={downloadHref(repo.fullName, refName, "zip")} className={menuItemClass} download>
        <DownloadIcon /> ZIP
      </a>
      <a href={downloadHref(repo.fullName, refName, "tar.gz")} className={menuItemClass} download>
        <DownloadIcon /> tar.gz
      </a>
    </Menu>
  );
}
