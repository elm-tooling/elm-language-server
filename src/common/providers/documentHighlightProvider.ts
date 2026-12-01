import { container } from "tsyringe";
import {
  Connection,
  DocumentHighlight,
  DocumentHighlightKind,
  DocumentHighlightParams,
  Position,
  Range,
} from "vscode-languageserver";
import { URI } from "vscode-uri";
import { References } from "../../compiler/references.js";
import { ElmWorkspaceMatcher } from "../util/elmWorkspaceMatcher.js";
import { TreeUtils } from "../util/treeUtils.js";
import { ITextDocumentPositionParams } from "./paramsExtensions.js";

export type DocumentHighlightResult = DocumentHighlight[] | null | undefined;

export class DocumentHighlightProvider {
  private connection: Connection;

  constructor() {
    this.connection = container.resolve<Connection>("Connection");
    this.connection.onDocumentHighlight(
      new ElmWorkspaceMatcher((param: DocumentHighlightParams) =>
        URI.parse(param.textDocument.uri),
      ).handle(this.handleDocumentHighlightRequest.bind(this)),
    );
  }

  protected handleDocumentHighlightRequest = (
    params: ITextDocumentPositionParams,
  ): DocumentHighlightResult => {
    this.connection.console.info(`Document highlights were requested`);

    const checker = params.program.getTypeChecker();
    const sourceFile = params.sourceFile;

    if (sourceFile) {
      const nodeAtPosition = TreeUtils.getNamedDescendantForPosition(
        sourceFile.tree.rootNode,
        params.position,
      );

      const definitionNode = checker.findDefinition(
        nodeAtPosition,
        sourceFile,
      ).symbol;

      const references = References.find(definitionNode, params.program);

      if (references) {
        return references
          .filter((a) => a.uri === params.textDocument.uri)
          .map((a) =>
            DocumentHighlight.create(
              Range.create(
                Position.create(
                  a.node.startPosition.row,
                  a.node.startPosition.column,
                ),
                Position.create(
                  a.node.endPosition.row,
                  a.node.endPosition.column,
                ),
              ),
              DocumentHighlightKind.Text,
            ),
          );
      }
    }

    return undefined;
  };
}
