import { FernGeneratorCli } from "../../../configuration/sdk/index.js";

const CONFIG: FernGeneratorCli.ReadmeConfig = {
    language: FernGeneratorCli.LanguageInfo.php({
        publishInfo: {
            packageName: "example/basic-php-sdk"
        }
    }),
    organization: "basic"
};

export default CONFIG;
