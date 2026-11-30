// Match entire items before redaction as well as after it. Editable local policy.
export const sensitivePatterns = [
  /(?:个人|身体|心理)健康|健康状况|身体状况|疾病|病情|病症|症状|患有|(?:医疗|临床)?诊断(?:出|为)|确诊|用药|服药|抑郁|癌症|糖尿病|艾滋|怀孕|病史|心理治疗|药物|血压|住院|(?<!外科)手术(?!式)|失眠/iu,
  /\b((?:mental|personal|physical)\s+health|health\s+(?:condition|issue|problem)|diagnosed\s+with|medical\s+diagnos\w*|disease|medicat\w*|depression|cancer|diabet\w*|hiv|pregnan\w*|therapy|patient)\b/iu,
  /宗教|信仰|佛教|基督|天主教|伊斯兰|穆斯林|无神论|政治|政党|党派|党员|党籍|支持.{0,8}党|反对.{0,8}党|政治选举/iu,
  /\b(religio\w*|christian|muslim|buddhis\w*|atheis\w*|political|democrat|republican|voter\b)\b/iu,
  /性取向|同性恋|双性恋|跨性别|异性恋|民族|族裔|汉族|回族|维吾尔|犯罪|前科|案底|坐牢|刑事/iu,
  /\b(sexual orientation|gay|lesbian|bisexual|transgender|ethnic\w*|racial|criminal|convict\w*|arrest\w*)\b/iu,
  /住址|家庭地址|居住在|住在|门牌|小区.{0,16}(栋|室|单元)|[路街巷道].{0,12}\d+号|\d+号.{0,12}(楼|室)|薪资|薪水|工资|年薪|月薪|银行账户|银行卡|财务账户|账户余额/iu,
  /\b(home address|live at|salary|income|bank account|credit card|account balance)\b/iu,
  /\b\d{1,6}\s+[\w .]{2,60}\s+(street|st|road|rd|avenue|ave|lane|ln)\b/iu,
  /他人.{0,6}(?:电话|手机|邮箱|微信|联系方式)|(?:同事|朋友|家人|亲属|客户|老板|导师).{0,10}(?:叫|姓|电话|手机|邮箱|微信|住址|联系方式)|紧急联系人|私人(?:电话|手机|邮箱|联系方式)/iu,
  /\b(contact details|(?:colleague|friend|family|client|personal|private).{0,12}(?:name|phone|mobile|e-?mail|contact|address)|emergency contact)\b/iu
];
