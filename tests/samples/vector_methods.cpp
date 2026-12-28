#include <iostream>
#include <vector>
using namespace std;

int next(vector<int>& counter) {
    counter.back() += 1;
    return counter.back();
}

int top(const vector<int>& items) {
    if (!items.empty()) return items.back();
    return 0;
}

void visit(vector<int>& path, int depth) {
    if (depth == 0) return;
    path.push_back(depth);
    visit(path, depth - 1);
    cout << path.size() << ':' << top(path) << ' ';
    path.pop_back();
}

int main() {
    vector<int> v;
    vector<int> counter{6};
    cout << top(v) << ' ';
    v.push_back(next(counter));
    v.push_back(v[0]);
    v.back() = v.back() + 1;
    cout << counter[0] << ' ' << v[v.size() - 1] << ' ';
    visit(v, 2);
    cout << v.size() << ' ' << v.back() << '\n';
    int i = 10;
    v.push_back(i++);
    cout << v.back() << ' ' << i << '\n';
}
