import Foundation
import HiyTestSupport

enum RepoFilesProxy {
    static func file(_ path: String) throws -> URL { try RepoFiles.repoFile(path) }
}
