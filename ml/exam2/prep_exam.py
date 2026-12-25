import sys,os;sys.path.insert(0,'..')
import shutil;shutil.copy('../m.pkl','m.pkl')  # frozen temperature net, only needed so ice.py's label code can run
src=open('../ice.py').read().split("tr=[x for x in rows")[0]
exec(src);print('ice-label roads',len(rows))
exec(open('../prep.py').read())
