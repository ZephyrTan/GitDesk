import { memo } from 'react'
import { ArrowUp, ArrowDown, Check, Files } from 'lucide-react'
import type { Review } from './model'
import './reviewScope.css'

export const ProjectStatus = memo(function ProjectStatus({ repo }: { repo: Review }) {
  const local = repo.files.reduce((n, f) => n + Number(!!(f.staged || f.unstaged || f.issue)), 0)
  const counts = repo.sync?.counts
  const tip = repo.sync
    ? '相对 ' + repo.sync.remote + ' 的本地记录，获取远端后更新'
    : '本机未找到唯一的同名远端记录，可在 Git 操作中获取远端'
  return (
    <div className="project-status" title={tip}>
      <span className={local ? 'dirty' : ''}>
        <Files size={12} />
        未提交 {local}
      </span>
      {counts ? (
        counts[0] || counts[1] ? (
          <>
            <span className={counts[0] ? 'ahead' : ''}>
              <ArrowUp size={12} />
              领先 {counts[0]}
            </span>
            <span className={counts[1] ? 'behind' : ''}>
              <ArrowDown size={12} />
              落后 {counts[1]}
            </span>
          </>
        ) : (
          <span className="aligned">
            <Check size={13} />
            与远端记录一致
          </span>
        )
      ) : (
        <span>
          {repo.branch === '(detached)' ? '分离 HEAD' : repo.sync ? '同步状态未知' : '无同名远端记录'}
        </span>
      )}
    </div>
  )
})
